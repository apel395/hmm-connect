import hashlib
from datetime import datetime, time
from io import BytesIO
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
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
from app.schemas.receiving_photo_import import SaveReceivingPhotoImport
from app.services.file_storage import FileStorageError
from app.services.goods_receipt_service import GoodsReceiptService

router = APIRouter(prefix="/photo-imports")
receive_user = require_permission("receiving.create")
MAX_FILES = 8
MAX_UPLOAD = 4 * 1024 * 1024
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
        raise HTTPException(413, "Upload at most 4 MB total")
    if data.startswith(b"\xff\xd8\xff") and file.content_type == "image/jpeg":
        return data, "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n") and file.content_type == "image/png":
        return data, "image/png"
    raise HTTPException(415, "Use JPEG or PNG invoice photos")


def job_payload(job):
    return {
        "id": job.id,
        "status": job.status,
        "extraction": job.extraction,
        "error_message": job.error_message,
        "receipt_ids": job.receipt_ids or [],
    }


def owned_job(db, job_id, user, *, lock=False):
    query = select(ReceivingPhotoImport).where(
        ReceivingPhotoImport.id == str(job_id), ReceivingPhotoImport.user_id == user.id,
    )
    job = db.scalar(query.with_for_update() if lock else query)
    if job is None:
        raise HTTPException(404, "Invoice photo import not found")
    return job


def lock_import_key(db: Session, key: UUID) -> None:
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"),
                   {"key": int.from_bytes(key.bytes[:8], "big", signed=True)})


@router.post("", status_code=202)
def upload_receiving_photos(
    photos: Annotated[list[UploadFile], File()],
    db: Session = Depends(get_db),
    user=Depends(receive_user),
):
    require_photo_import(db, user)
    if not 1 <= len(photos) <= MAX_FILES:
        raise HTTPException(422, "Upload 1 to 8 pages of one invoice")
    inputs = []
    remaining = MAX_UPLOAD
    for file in photos:
        data, mime_type = read_photo(file, remaining)
        remaining -= len(data)
        inputs.append((file, data, mime_type, hashlib.sha256(data).hexdigest()))
    checksums = [checksum for _, _, _, checksum in inputs]
    if len(set(checksums)) != len(checksums):
        raise HTTPException(422, "The upload contains an identical photo twice")
    upload_id = uuid5(NAMESPACE_URL, f"hmm/receiving/{user.id}/{'/'.join(checksums)}")
    lock_import_key(db, upload_id)
    job = db.get(ReceivingPhotoImport, str(upload_id))
    if job:
        if job.status == "FAILED":
            job.status, job.error_message = "QUEUED", None
            db.commit()
        return job_payload(job)

    storage = get_document_storage()
    objects = []
    try:
        for index, (file, data, mime_type, checksum) in enumerate(inputs, start=1):
            name = f"{index}.{'jpg' if mime_type == 'image/jpeg' else 'png'}"
            path = f"receiving-photo-imports/{upload_id}/{name}"
            storage.save(BytesIO(data), path, max_bytes=MAX_UPLOAD)
            objects.append({
                "path": path, "name": sanitized_filename(file.filename), "stored_name": name,
                "mime_type": mime_type, "size": len(data), "checksum": checksum,
            })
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
            raise HTTPException(503, "Could not store invoice photos") from exc
        raise
    return job_payload(job)


@router.get("/{job_id}")
def get_receiving_photo_import(job_id: UUID, db: Session = Depends(get_db), user=Depends(receive_user)):
    require_photo_import(db, user)
    return job_payload(owned_job(db, job_id, user))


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
        raise HTTPException(409, "Read the invoice photos before saving")
    dates = {delivery.date for delivery in data.deliveries}
    if len(dates) != len(data.deliveries):
        raise HTTPException(422, "Combine items belonging to the same receiving date")
    invoice_number = (data.invoice_number or "").strip() or None
    product_ids = {item.product_id for delivery in data.deliveries for item in delivery.items}
    active_buy_products = set(db.scalars(select(Product.id).where(
        Product.id.in_(product_ids), Product.is_active.is_(True), Product.item_type == "BUY",
    )))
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
    split = len(dates) > 1
    notes = "\n".join(filter(None, [
        f"Supplier invoice: {invoice_number}" if invoice_number else None,
        f"Invoice date: {data.invoice_date}" if data.invoice_date else None,
        f"Printed invoice total: {data.invoice_total}" if data.invoice_total else None,
        f"Supplier PO reference: {data.purchase_order_number}" if data.purchase_order_number else None,
        "Shared invoice across delivery dates. Consolidate the receipt lines in AP." if split else None,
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
                supplier_invoice_date=None if split else data.invoice_date,
                notes=notes or None,
                items=delivery.items,
            ),
        )
        if not split:
            receipt.supplier_document_total = data.invoice_total
        receipt_ids.append(receipt.id)
        for photo in job.photos:
            db.add(DocumentAttachment(
                entity_type="GOODS_RECEIPT", entity_id=receipt.id, attachment_type=ATTACHMENT_TYPE,
                document_number=invoice_number, document_date=data.invoice_date,
                original_file_name=photo["name"], stored_file_name=photo["stored_name"],
                storage_provider=storage.provider_name, storage_path=photo["path"],
                mime_type=photo["mime_type"], file_size=photo["size"], checksum_sha256=photo["checksum"],
                source_type="HISTORICAL_IMPORT", uploaded_by_id=user.id,
            ))
    job.status, job.receipt_ids = "SAVED", receipt_ids
    job.supplier_id, job.invoice_number = data.supplier_id, invoice_number
    db.commit()
    return job_payload(job)
