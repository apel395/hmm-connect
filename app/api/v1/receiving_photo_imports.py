import hashlib
from datetime import datetime, time
from io import BytesIO
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.api.v1.document_attachments import get_document_storage, sanitized_filename
from app.core.config import settings
from app.core.database import database_key_for_session, get_db
from app.core.db_scope import PRIMARY_DB_KEY
from app.dependencies.authorization import has_permission, require_permission
from app.models.document_attachment import DocumentAttachment
from app.models.goods_receipt import GoodsReceipt
from app.models.product import Product
from app.models.supplier_invoice import SupplierInvoice
from app.models.receiving_photo_import import ReceivingPhotoImport
from app.schemas.goods_receipt import GoodsReceiptCreate
from app.schemas.receiving_photo_import import (
    MAX_PHOTO_BYTES, PhotoCatalog, SaveReceivingPhotoImport, SaveReceivingPhotoReview, StartPhotoUpload,
)
from app.services.file_storage import FileStorageError
from app.services.goods_receipt_service import GoodsReceiptService
from app.services.receiving_photo_items import match_photo_items
from app.services.receiving_photo_review import apply_document_ppn

router = APIRouter(prefix="/photo-imports")
receive_user = require_permission("receiving.create")
MAX_LEGACY_FILES = 8
ATTACHMENT_TYPE = "HISTORICAL_INVOICE_PHOTO"


def available(db) -> bool:
    return bool(database_key_for_session(db) == PRIMARY_DB_KEY
                and settings.RECEIVING_PHOTO_IMPORT_ENABLED and settings.S3_BUCKET)


@router.get("/availability")
def photo_import_availability(db: Session = Depends(get_db), user=Depends(receive_user)):
    return {"enabled": has_permission(user, "receiving.post") and available(db)}


def require_photo_import(db, user):
    if not has_permission(user, "receiving.post"):
        raise HTTPException(403, "Historical Receiving permission required")
    if not available(db):
        raise HTTPException(503, "Receiving photo import is unavailable")


def read_photo(file: UploadFile, limit: int) -> tuple[bytes, str]:
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, "Selected photo exceeds the upload size limit")
    if data.startswith(b"\xff\xd8\xff") and file.content_type == "image/jpeg":
        return data, "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n") and file.content_type == "image/png":
        return data, "image/png"
    raise HTTPException(415, "Use JPEG or PNG document photos")


def job_payload(job):
    extraction = job.extraction if job.status in ("READY", "SAVED") else None
    review_progress = None
    if extraction and "review_progress" in extraction:
        extraction = extraction.copy()
        progress = extraction.pop("review_progress")
        if job.status == "READY":
            review_progress = progress
    if job.status == "READY" and extraction:
        extraction = apply_document_ppn(extraction)
    return {
        "id": job.id,
        "status": job.status,
        "extraction": extraction,
        "review_progress": review_progress,
        "error_message": job.error_message,
        "receipt_ids": job.receipt_ids or [],
        "uploaded_pages": [index for index, photo in enumerate(job.photos, 1) if "path" in photo],
    }


def owned_job(db, job_id, user, *, lock=False):
    query = select(ReceivingPhotoImport).where(
        ReceivingPhotoImport.id == str(job_id), ReceivingPhotoImport.user_id == user.id,
    )
    job = db.scalar(query.with_for_update() if lock else query)
    if job is None:
        raise HTTPException(404, "Document photo import not found")
    return job


def lock_import_key(db: Session, key: UUID) -> None:
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"),
                   {"key": int.from_bytes(key.bytes[:8], "big", signed=True)})


def document_job_id(user_id: int, checksums: list[str]) -> UUID:
    return uuid5(NAMESPACE_URL, f"hmm/receiving/{user_id}/{'/'.join(checksums)}")


def store_photo(storage, job_id: UUID, index: int, file: UploadFile, data: bytes, mime_type: str, checksum: str) -> dict:
    name = f"{index}.{'jpg' if mime_type == 'image/jpeg' else 'png'}"
    path = f"receiving-photo-imports/{job_id}/{name}"
    storage.save(BytesIO(data), path, max_bytes=MAX_PHOTO_BYTES)
    return {
        "path": path, "name": sanitized_filename(file.filename), "stored_name": name,
        "mime_type": mime_type, "size": len(data), "checksum": checksum,
    }


@router.post("", status_code=202)
def upload_receiving_photos(
    photos: Annotated[list[UploadFile], File()],
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    if not 1 <= len(photos) <= MAX_LEGACY_FILES:
        raise HTTPException(422, "Upload 1 to 8 pages of one document")
    inputs = []
    remaining = MAX_PHOTO_BYTES
    for file in photos:
        data, mime_type = read_photo(file, remaining)
        remaining -= len(data)
        inputs.append((file, data, mime_type, hashlib.sha256(data).hexdigest()))
    checksums = [checksum for _, _, _, checksum in inputs]
    if len(set(checksums)) != len(checksums):
        raise HTTPException(422, "The upload contains an identical photo twice")
    upload_id = document_job_id(user.id, checksums)
    lock_import_key(db, upload_id)
    job = db.get(ReceivingPhotoImport, str(upload_id))
    if job:
        if job.status == "UPLOADING":
            raise HTTPException(409, "Use the page upload to resume this document")
        if job.status == "FAILED":
            job.status, job.error_message = "QUEUED", None
            db.commit()
        return job_payload(job)

    storage = get_document_storage()
    objects = []
    try:
        for index, (file, data, mime_type, checksum) in enumerate(inputs, start=1):
            objects.append(store_photo(storage, upload_id, index, file, data, mime_type, checksum))
        job = ReceivingPhotoImport(id=str(upload_id), user_id=user.id, status="QUEUED", photos=objects)
        db.add(job)
        db.commit()
    except Exception as exc:
        db.rollback()
        for photo in objects:
            try:
                storage.delete(photo["path"])
            except FileStorageError:
                pass
        if isinstance(exc, FileStorageError):
            raise HTTPException(503, "Could not store document photos") from exc
        raise
    return job_payload(job)


@router.post("/uploads", status_code=202)
def start_receiving_photo_upload(
    data: StartPhotoUpload,
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    job_id = document_job_id(user.id, [page.checksum for page in data.pages])
    lock_import_key(db, job_id)
    job = db.get(ReceivingPhotoImport, str(job_id))
    if not job:
        job = ReceivingPhotoImport(
            id=str(job_id), user_id=user.id, status="UPLOADING",
            photos=[page.model_dump() for page in data.pages],
        )
        db.add(job)
        db.commit()
    return job_payload(job)


@router.post("/uploads/{job_id}/pages/{page}")
def upload_receiving_photo_page(
    job_id: UUID,
    page: int,
    photo: Annotated[UploadFile, File()],
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user, lock=True)
    if not 1 <= page <= len(job.photos):
        raise HTTPException(422, "Page is outside this document")
    slot = job.photos[page - 1]
    if "path" in slot:
        return job_payload(job)
    if job.status != "UPLOADING":
        raise HTTPException(409, "This document is no longer accepting pages")

    data, mime_type = read_photo(photo, MAX_PHOTO_BYTES)
    checksum = hashlib.sha256(data).hexdigest()
    if len(data) != slot["size"] or checksum != slot["checksum"]:
        raise HTTPException(422, "Uploaded page differs from the selected file")

    try:
        stored = store_photo(get_document_storage(), job_id, page, photo, data, mime_type, checksum)
    except FileStorageError as exc:
        raise HTTPException(503, "Could not store the photo page") from exc
    photos = list(job.photos)
    photos[page - 1] = stored
    job.photos = photos
    db.commit()
    return job_payload(job)


@router.post("/uploads/{job_id}/complete", status_code=202)
def complete_receiving_photo_upload(
    job_id: UUID,
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user, lock=True)
    if job.status in ("UPLOADING", "FAILED"):
        if not all("path" in photo for photo in job.photos):
            raise HTTPException(409, "Upload all document pages before reading them")
        job.status, job.error_message = "QUEUED", None
        db.commit()
    return job_payload(job)


@router.post("/{job_id}/reread", status_code=202)
def reread_receiving_photo_import(
    job_id: UUID, db: Session = Depends(get_db), user=Depends(receive_user),
    discard_review_revision: str | None = None,
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user, lock=True)
    if job.status == "READY":
        progress = (job.extraction or {}).get("review_progress")
        if progress and progress["revision"] != discard_review_revision:
            raise HTTPException(409, "Re-reading replaces saved review progress. Reopen the import to review the current version.")
        if not job.photos or not all("path" in photo for photo in job.photos):
            raise HTTPException(409, "Upload all document pages before re-reading them")
        job.status, job.error_message, job.extraction = "QUEUED", None, None
        db.commit()
    return job_payload(job)


@router.put("/{job_id}/review")
def save_receiving_photo_review(
    job_id: UUID, data: SaveReceivingPhotoReview,
    db: Session = Depends(get_db), user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user, lock=True)
    if job.status != "READY" or not job.extraction:
        raise HTTPException(409, "Open a completed photo read to save review progress")
    current = job.extraction.get("review_progress") or {}
    if data.revision != current.get("revision"):
        raise HTTPException(409, "Review progress changed in another window. Reopen the import to load the latest version.")
    progress = data.model_dump(exclude_unset=True)
    progress["revision"] = str(uuid4())
    job.extraction = job.extraction | {"review_progress": progress}
    db.commit()
    return job_payload(job)


@router.get("")
def list_receiving_photo_drafts(db: Session = Depends(get_db), user=Depends(receive_user)):
    require_photo_import(db, user)
    jobs = db.scalars(
        select(ReceivingPhotoImport)
        .where(
            ReceivingPhotoImport.user_id == user.id,
            ReceivingPhotoImport.status.in_(("QUEUED", "PROCESSING", "READY", "FAILED")),
        )
        .order_by(ReceivingPhotoImport.created_at.desc(), ReceivingPhotoImport.id)
        .limit(30)
    )
    return {"jobs": [
        {"id": job.id, "status": job.status, "name": job.photos[0].get("name"), "created_at": job.created_at}
        for job in jobs if job.photos
    ]}


@router.get("/{job_id}/photos/{page}")
def get_receiving_photo_source(
    job_id: UUID, page: int, db: Session = Depends(get_db), user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user)
    if not 1 <= page <= len(job.photos) or "path" not in job.photos[page - 1]:
        raise HTTPException(404, "Document photo not found")
    photo = job.photos[page - 1]
    try:
        with get_document_storage().open(photo["path"]) as source:
            content = source.read(MAX_PHOTO_BYTES + 1)
    except FileStorageError as exc:
        raise HTTPException(503, "Could not read the stored photo") from exc
    if len(content) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Stored photo exceeds the upload size limit")
    return Response(content, media_type=photo["mime_type"], headers={"Cache-Control": "private, no-store"})


@router.get("/{job_id}")
def get_receiving_photo_import(job_id: UUID, db: Session = Depends(get_db), user=Depends(receive_user)):
    require_photo_import(db, user)
    return job_payload(owned_job(db, job_id, user))


@router.get("/{job_id}/item-matches")
def get_photo_item_matches(
    job_id: UUID,
    catalog_type: PhotoCatalog,
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user)
    if job.status not in ("READY", "SAVED") or not job.extraction:
        raise HTTPException(409, "Read the photos before checking Item Master")
    return match_photo_items(db, catalog_type, job.extraction["lines"])


@router.post("/{job_id}/drafts")
def save_receiving_photo_drafts(
    job_id: UUID,
    data: SaveReceivingPhotoImport,
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    job = owned_job(db, job_id, user, lock=True)
    if job.status == "SAVED":
        return job_payload(job)
    if job.status != "READY":
        raise HTTPException(409, "Read the document photos before saving")
    dates = {delivery.date for delivery in data.deliveries}
    if len(dates) != len(data.deliveries):
        raise HTTPException(422, "Combine items belonging to the same receiving date")
    document_type = data.document_type or (job.extraction or {}).get("document_type")
    is_report = document_type == "RECEIVING_REPORT"
    source_label = {
        "RECEIVING_REPORT": "Receiving Report",
        "PURCHASE_RECEIPT": "Purchase receipt",
        "PURCHASE_ORDER": "Purchase order",
        "DELIVERY_NOTE": "Delivery note",
        "OTHER": "Purchasing document",
    }.get(document_type)
    invoice_number = None if source_label else (data.invoice_number or "").strip() or None
    invoice_date = None if source_label else data.invoice_date
    invoice_total = None if source_label else data.invoice_total
    source_number = (data.document_number or "").strip() or None
    source_total = data.reported_document_total
    if source_total is None:
        source_total = data.reported_receiving_total
    if is_report and source_total is None:
        # Older clients sent the printed report total in the invoice field.
        source_total = data.invoice_total
    product_ids = {item.product_id for delivery in data.deliveries for item in delivery.items}
    product_query = select(Product.id).where(
        Product.id.in_(product_ids), Product.is_active.is_(True), Product.item_type == "BUY",
    )
    if data.catalog_type:
        product_query = product_query.where(Product.catalog_type == data.catalog_type)
    active_buy_products = set(db.scalars(product_query))
    if product_ids != active_buy_products:
        raise HTTPException(422, "Choose active BUY items for every receiving line")
    if invoice_number:
        normalized = invoice_number.lower()
        lock_import_key(db, uuid5(NAMESPACE_URL, f"hmm/receiving/invoice/{data.supplier_id}/{normalized}"))
        existing_import = db.scalar(select(ReceivingPhotoImport.id).where(
            ReceivingPhotoImport.supplier_id == data.supplier_id,
            func.lower(ReceivingPhotoImport.invoice_number) == normalized,
        ).limit(1))
        existing_receipt = db.scalar(select(GoodsReceipt.id).where(
            GoodsReceipt.supplier_id == data.supplier_id,
            func.lower(func.trim(GoodsReceipt.supplier_invoice_number)) == normalized,
            GoodsReceipt.status.in_(("DRAFT", "POSTED")),
        ).limit(1))
        existing_invoice = db.scalar(select(SupplierInvoice.id).where(
            SupplierInvoice.supplier_id == data.supplier_id,
            func.lower(func.trim(SupplierInvoice.supplier_invoice_number)) == normalized,
            SupplierInvoice.status.notin_(("REJECTED", "VOID")),
        ).limit(1))
        if existing_import or existing_receipt or existing_invoice:
            raise HTTPException(409, "This supplier invoice already appears in Receiving or AP. Open the existing record before importing it again.")
    tax = data.document_tax
    tax_note = None
    if tax and tax.status == "PRINTED":
        inclusion = {True: "included in the printed total", False: "separate from the printed total",
                     None: "inclusion unconfirmed"}[tax.included_in_total]
        tax_note = f"Printed tax: {tax.amount:.2f} ({inclusion}; confirm in AP)"
    elif tax:
        tax_note = {
            "NOT_SHOWN": "Document tax: not shown",
            "UNREADABLE": "Document tax: unreadable; confirm in AP",
            "UNKNOWN": "Document tax: unconfirmed",
        }[tax.status]
    split = len(dates) > 1
    notes = "\n".join(filter(None, [
        (data.notes or "").strip(),
        f"Supplier invoice: {invoice_number}" if invoice_number else None,
        f"Invoice date: {invoice_date}" if invoice_date else None,
        f"Printed invoice total: {invoice_total}" if invoice_total is not None else None,
        f"{source_label} reference: {source_number}" if source_label and source_number else None,
        f"{source_label} date: {data.document_date}" if source_label and data.document_date else None,
        f"Printed {source_label} total: {source_total}" if source_label and source_total is not None else None,
        tax_note,
        f"Supplier PO reference: {data.purchase_order_number}" if data.purchase_order_number else None,
        "Shared invoice across delivery dates. Consolidate the receipt lines in AP." if split and invoice_number else None,
    ]))
    receipt_ids = []
    storage = get_document_storage()
    for delivery in sorted(data.deliveries, key=lambda delivery: delivery.date):
        receipt = GoodsReceiptService.create(
            db, user=user, commit=False,
            data=GoodsReceiptCreate(
                source_type="HISTORICAL_ENTRY",
                supplier_id=data.supplier_id,
                business_unit_id=data.business_unit_id,
                department_id=data.department_id,
                location_id=data.location_id,
                warehouse_id=data.warehouse_id,
                received_at=datetime.combine(delivery.date, time(), tzinfo=ZoneInfo("Asia/Jakarta")),
                external_reference=data.delivery_note_number,
                supplier_invoice_number=None if split else invoice_number,
                supplier_invoice_date=None if split else invoice_date,
                notes=notes or None,
                items=[
                    item.model_copy(update={"is_taxable": False, "tax_rate": 0})
                    for item in delivery.items
                ] if data.document_type == "RECEIVING_REPORT" or tax is not None else delivery.items,
            ),
        )
        if not split:
            receipt.supplier_document_total = invoice_total
        receipt_ids.append(receipt.id)
        for photo in job.photos:
            db.add(DocumentAttachment(
                entity_type="GOODS_RECEIPT", entity_id=receipt.id, attachment_type=ATTACHMENT_TYPE,
                document_number=invoice_number or source_number,
                document_date=invoice_date if not source_label else data.document_date or (delivery.date if is_report else None),
                original_file_name=photo["name"], stored_file_name=photo["stored_name"],
                storage_provider=storage.provider_name, storage_path=photo["path"],
                mime_type=photo["mime_type"], file_size=photo["size"], checksum_sha256=photo["checksum"],
                source_type="HISTORICAL_IMPORT", uploaded_by_id=user.id,
            ))
    if job.extraction and "review_progress" in job.extraction:
        job.extraction = {key: value for key, value in job.extraction.items() if key != "review_progress"}
    job.status, job.receipt_ids = "SAVED", receipt_ids
    job.supplier_id, job.invoice_number = data.supplier_id, invoice_number
    db.commit()
    return job_payload(job)
