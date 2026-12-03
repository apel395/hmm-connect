import hashlib
import json
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from io import BytesIO
from uuid import UUID

import httpx
import pytest
from fastapi import HTTPException, UploadFile

from app.api.v1 import receiving_photo_imports as api
from app.models.document_attachment import DocumentAttachment
from app.models.fiscal_period import FiscalPeriod
from app.models.goods_receipt import GoodsReceipt
from app.models.product import Product
from app.models.stock_movement import StockMovement
from app.models.supplier_invoice import SupplierInvoice
from app.schemas.receiving_photo_import import PhotoLine, PhotoPageExtraction, SaveReceivingPhotoImport, StartPhotoUpload
from app.scripts import receiving_photo_worker as worker
from app.services.file_storage import LocalFileStorage
from app.services.goods_receipt_service import GoodsReceiptService
from app.services.receiving_photo_review import assemble_photo_pages, compare_photo_page_rows, review_photo_line
from test_receiving_line_destinations import setup_receiving
from test_stock_opname_functional import stock_db


@pytest.fixture
def photo_import(stock_db, monkeypatch, tmp_path):
    db, warehouse, user, products, _, _, supplier = setup_receiving(stock_db)
    monkeypatch.setattr(api.settings, "RECEIVING_PHOTO_IMPORT_ENABLED", True)
    monkeypatch.setattr(api.settings, "S3_BUCKET", "test-only")
    storage = LocalFileStorage(tmp_path)
    monkeypatch.setattr(api, "get_document_storage", lambda: storage)
    for month, end in [(2, 28), (3, 31)]:
        db.add(FiscalPeriod(fiscal_year=2026, fiscal_month=month, period_name=f"Test {month}",
                            start_date=date(2026, month, 1), end_date=date(2026, month, end),
                            is_open=True, is_closed=False, allow_backdated_entries=True))
    monkeypatch.setattr("app.services.fiscal_period_service.FiscalPeriodService.business_today",
                        lambda: date(2026, 5, 1))
    db.commit()
    photos = [
        UploadFile(BytesIO(b"\xff\xd8\xffheader"), filename="header.jpg", headers={"content-type": "image/jpeg"}),
        UploadFile(BytesIO(b"\xff\xd8\xffcontinuation"), filename="continuation.jpg", headers={"content-type": "image/jpeg"}),
    ]
    started = api.upload_receiving_photos(photos, db, user)
    assert started["status"] == "QUEUED"
    job_id = UUID(started["id"])
    assert api.get_receiving_photo_import(job_id, db, user)["status"] == "QUEUED"
    job = api.owned_job(db, job_id, user)
    job.status = "READY"
    db.commit()

    payload = {
        "supplier_id": supplier.id, "business_unit_id": user.default_business_unit_id,
        "location_id": user.location_id, "department_id": user.default_department_id,
        "warehouse_id": warehouse.id, "invoice_number": "062-INV-BPS-II-2026",
        "invoice_date": "2026-02-26", "invoice_total": "150000.00",
        "deliveries": [
            {"date": day, "items": [{"product_id": products[0].id, "quantity": "5", "unit_cost": "15000"}]}
            for day in ["2026-02-26", "2026-03-02"]
        ],
    }
    return db, user, job_id, payload


def test_two_delivery_dates_keep_evidence_and_retry_is_idempotent(photo_import):
    db, user, job_id, payload = photo_import
    reviewed = SaveReceivingPhotoImport.model_validate(payload)
    saved = api.save_receiving_photo_drafts(job_id, reviewed, db, user)
    assert saved["status"] == "SAVED"
    assert api.save_receiving_photo_drafts(job_id, reviewed, db, user) == saved
    receipts = [db.get(GoodsReceipt, receipt_id) for receipt_id in saved["receipt_ids"]]
    assert [GoodsReceiptService.business_date(row.received_at) for row in receipts] == [
        date(2026, 2, 26), date(2026, 3, 2),
    ]
    assert all(row.status == "DRAFT" and row.subtotal == Decimal("75000.00") for row in receipts)
    assert all(row.supplier_invoice_number is None and payload["invoice_number"] in row.notes for row in receipts)
    assert db.query(DocumentAttachment).count() == 4
    assert all(row.document_number == payload["invoice_number"] for row in db.query(DocumentAttachment))
    assert db.query(StockMovement).count() == db.query(SupplierInvoice).count() == 0


def test_closed_second_delivery_rolls_back_first_draft(photo_import):
    db, user, job_id, payload = photo_import
    period = db.query(FiscalPeriod).filter_by(fiscal_year=2026, fiscal_month=3).one()
    period.is_open = False
    period.is_closed = True
    db.commit()
    with pytest.raises(HTTPException):
        api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    db.rollback()
    assert db.query(GoodsReceipt).count() == db.query(DocumentAttachment).count() == 0
    assert api.get_receiving_photo_import(job_id, db, user)["status"] == "READY"


def test_single_delivery_keeps_invoice_fields(photo_import):
    db, user, job_id, payload = photo_import
    payload["deliveries"].pop()
    saved = api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    receipt = db.get(GoodsReceipt, saved["receipt_ids"][0])
    assert receipt.supplier_invoice_number == payload["invoice_number"]
    assert receipt.supplier_document_total == Decimal("150000.00")
    assert receipt.supplier_invoice_date == date(2026, 2, 26)


def test_extraction_preserves_delivery_columns_and_unreadable_cells(monkeypatch):
    extracted = {
        "document_type": "SUPPLIER_INVOICE",
        "printed_totals": None, "printed_page_number": None,
        "supplier_name": "Batam Provision Services",
        "document_date": "2026-02-26",
        "delivery_note_number": "062-INV-BPS-II-2026", "warnings": ["Page 2 item is covered."],
        "lines": [
            {"page": 1, "description": "Bawang Bombay", "item_code": None, "unit": "Kg", "unit_from_uom_column": True,
             "unit_cost": "15000", "printed_line_dpp": None, "ppn_amount": None, "ppn_percent": None, "taxable": None, "ppn_unreadable": False, "quantities": [
                 {"delivery_date": "2026-02-26", "quantity": "5", "column": "QUANTITY"},
                 {"delivery_date": "2026-03-02", "quantity": "5", "column": "QUANTITY"},
             ]},
            {"page": 2, "description": None, "item_code": None, "unit": "Kg", "unit_from_uom_column": True, "unit_cost": None, "printed_line_dpp": None, "ppn_amount": None, "ppn_percent": None, "taxable": None, "ppn_unreadable": False,
             "quantities": [{"delivery_date": "2026-03-02", "quantity": None, "column": "QUANTITY"}]},
        ],
    }

    class Storage:
        def open(self, path):
            return BytesIO(path.encode())

    calls = []
    encode = json.dumps

    def responses(url, *, headers, json, timeout):
        assert url == "https://api.openai.com/v1/responses"
        assert json["store"] is False
        content = json["input"][0]["content"]
        assert sum(part["type"] == "input_image" for part in content) == 1
        assert json["text"]["format"]["strict"] is True
        page = len(calls) + 1
        calls.append(content[0]["text"])
        if page > 1:
            assert '"delivery_date_columns": ["2026-02-26", "2026-03-02"]' in content[0]["text"]
        data = {
            **extracted,
            "page_content": "ITEM_TABLE" if page <= 2 else "SUPPORTING_PAGE",
            "header_delivery_date": None,
            "delivery_date_columns": ["2026-02-26", "2026-03-02"] if page == 1 else [],
            "warnings": extracted["warnings"] if page == 2 else [],
            "lines": [{**extracted["lines"][page - 1], "row_number": page}] if page <= 2 else [],
        }
        return httpx.Response(
            status_code=200, request=httpx.Request("POST", url),
            json={"status": "completed", "output": [{"content": [{"type": "output_text", "text": encode(data)}]}]},
        )

    monkeypatch.setattr(worker, "S3FileStorage", lambda *_: Storage())
    monkeypatch.setattr(worker.httpx, "post", responses)
    actual = worker.extract_photos([
        {"path": "header.jpg", "mime_type": "image/jpeg"},
        {"path": "continuation.jpg", "mime_type": "image/jpeg"},
        {"path": "signature.jpg", "mime_type": "image/jpeg"},
    ])
    assert len(calls) == 3
    assert [line["quantities"] for line in actual["lines"]] == [line["quantities"] for line in extracted["lines"]]
    assert actual["delivery_note_number"] == extracted["delivery_note_number"]
    assert actual["document_date"] == extracted["document_date"]
    assert actual["warnings"] == ["Page 2: Page 2 item is covered.", "No item rows were read from page 3. Check the source photo."]

def test_receiving_report_keeps_delivery_dates_and_tax_as_evidence(photo_import):
    db, user, job_id, payload = photo_import
    product_id = payload["deliveries"][0]["items"][0]["product_id"]
    payload.update({
        "document_type": "RECEIVING_REPORT",
        "reported_receiving_total": "3199500",
        "document_tax": {"status": "NOT_SHOWN"},
        "deliveries": [
            {"date": f"2026-03-{day}", "items": [
                {"product_id": product_id, "quantity": qty, "unit_cost": price}
                for qty, price in rows
            ]}
            for day, rows in [
                (27, [(16, 18000)]),
                (29, [(52, 14500)]),
                (31, [(47, 14500), (16, 18000), (66, 18000)]),
            ]
        ],
    })
    saved = api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    receipts = [db.get(GoodsReceipt, receipt_id) for receipt_id in saved["receipt_ids"]]
    assert [GoodsReceiptService.business_date(row.received_at).day for row in receipts] == [27, 29, 31]
    assert [row.total_amount for row in receipts] == [288000, 754000, 2157500]
    assert all(row.tax_amount == 0 and "Document tax: not shown" in row.notes for row in receipts)
    assert all(row.supplier_invoice_date is None and row.supplier_invoice_number is None for row in receipts)
    assert all(row.supplier_document_total is None for row in receipts)
    assert all("Printed Receiving Report total: 3199500" in row.notes for row in receipts)


def test_legacy_report_client_does_not_promote_report_total_to_invoice(photo_import):
    db, user, job_id, payload = photo_import
    api.owned_job(db, job_id, user).extraction = {"document_type": "RECEIVING_REPORT"}
    db.commit()
    payload["deliveries"].pop()
    payload["document_tax"] = {"status": "PRINTED", "amount": "10000", "included_in_total": True}
    payload["deliveries"][0]["items"][0].update(is_taxable=True, tax_rate=10)
    saved = api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    receipt = db.get(GoodsReceipt, saved["receipt_ids"][0])
    assert receipt.tax_amount == 0
    assert receipt.supplier_document_total is None
    assert receipt.supplier_invoice_date is None
    assert "Printed tax: 10000.00 (included in the printed total; confirm in AP)" in receipt.notes
    assert "Printed Receiving Report total: 150000.00" in receipt.notes


@pytest.mark.parametrize(("document_type", "label"), [
    ("PURCHASE_RECEIPT", "Purchase receipt"),
    ("PURCHASE_ORDER", "Purchase order"),
    ("DELIVERY_NOTE", "Delivery note"),
    ("OTHER", "Purchasing document"),
])
def test_purchasing_document_saves_source_header_and_one_receiving_date(photo_import, document_type, label):
    db, user, job_id, payload = photo_import
    payload["deliveries"][0]["items"].extend(payload["deliveries"].pop()["items"])
    payload.update(
        document_type=document_type,
        document_number="SOURCE-001",
        document_date="2026-02-20",
        reported_document_total="150000.00",
    )
    saved = api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    receipt, = [db.get(GoodsReceipt, receipt_id) for receipt_id in saved["receipt_ids"]]
    assert GoodsReceiptService.business_date(receipt.received_at) == date(2026, 2, 26)
    assert len(receipt.items) == 2
    assert receipt.supplier_invoice_number is None
    assert receipt.supplier_invoice_date is None
    assert receipt.supplier_document_total is None
    assert f"{label} reference: SOURCE-001" in receipt.notes
    assert f"{label} date: 2026-02-20" in receipt.notes
    assert f"Printed {label} total: 150000.00" in receipt.notes
    for attachment in db.query(DocumentAttachment).filter_by(entity_id=receipt.id):
        assert attachment.document_number == "SOURCE-001"
        assert attachment.document_date == date(2026, 2, 20)


def test_item_focused_review_saves_only_receiving_fields(photo_import):
    db, user, job_id, payload = photo_import
    api.owned_job(db, job_id, user).extraction = {"document_type": "RECEIVING_REPORT"}
    db.commit()
    for field in ("invoice_number", "invoice_date", "invoice_total"):
        payload.pop(field)
    payload["deliveries"].pop()
    payload["deliveries"][0]["items"][0].update(is_taxable=True, tax_rate="11")
    payload.update(delivery_note_number="RR-123", notes="Checked by the receiving team.")
    saved = api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    receipt = db.get(GoodsReceipt, saved["receipt_ids"][0])
    assert receipt.external_reference == "RR-123"
    assert receipt.notes == "Checked by the receiving team."
    assert receipt.tax_amount == 8250
    assert receipt.supplier_invoice_number is None
    assert receipt.supplier_document_total is None


def test_photo_item_matching_checks_inactive_items_and_groups_repeated_names(photo_import):
    db, user, job_id, payload = photo_import
    item = db.get(Product, payload["deliveries"][0]["items"][0]["product_id"])
    item.name, item.uom, item.catalog_type = "Siomay Minas", "PORSI", "CATERING"
    other = db.query(Product).filter(Product.id != item.id).first()
    other.name, other.uom, other.catalog_type, other.is_active = "SIOMAY", "PORSI", "CATERING", False
    api.owned_job(db, job_id, user).extraction = {"lines": [
        {"description": " SIOMAY  MINAS ", "unit": "porsi"},
        {"description": "Siomay Minas", "unit": "PORSI"},
        {"description": "SIOMAY MINAS", "unit": "box"},
        {"description": "SIOMAY", "unit": "porsi"},
        {"description": "BATAGOR", "unit": "porsi"},
        {"description": None, "unit": "porsi"},
    ]}
    db.commit()

    matches = api.get_photo_item_matches(job_id, "CATERING", db, user)["lines"]
    assert [match["status"] for match in matches] == ["MATCHED", "MATCHED", "REVIEW", "REVIEW", "MISSING", "UNREADABLE"]
    assert matches[0]["group"] == matches[1]["group"] == 0
    assert matches[0]["product"]["id"] == item.id
    assert matches[2]["product"] is None
    assert matches[3]["candidates"][0]["is_active"] is False
    assert api.get_photo_item_matches(job_id, "HOTEL", db, user)["lines"][0]["status"] == "MISSING"


def test_large_document_resumes_missing_pages_and_preserves_order(photo_import):
    db, user, _, payload = photo_import
    pages = [b"\xff\xd8\xff" + bytes([index]) * (2 * 1024 * 1024) for index in range(1, 4)]
    manifest = StartPhotoUpload(pages=[
        {"size": len(page), "checksum": hashlib.sha256(page).hexdigest()} for page in pages
    ])
    started = api.start_receiving_photo_upload(manifest, db, user)
    job_id = UUID(started["id"])
    assert started["status"] == "UPLOADING"
    assert started["uploaded_pages"] == []

    def upload(page, data):
        return api.upload_receiving_photo_page(job_id, page, UploadFile(
            BytesIO(data), filename=f"{page}.jpg", headers={"content-type": "image/jpeg"},
        ), db, user)

    with pytest.raises(HTTPException, match="differs from the selected file"):
        upload(1, pages[1])
    assert upload(2, pages[1])["uploaded_pages"] == [2]
    assert api.start_receiving_photo_upload(manifest, db, user)["uploaded_pages"] == [2]
    with pytest.raises(HTTPException, match="Upload all document pages"):
        api.complete_receiving_photo_upload(job_id, db, user)
    assert upload(1, pages[0])["uploaded_pages"] == [1, 2]
    assert upload(3, pages[2])["uploaded_pages"] == [1, 2, 3]

    queued = api.complete_receiving_photo_upload(job_id, db, user)
    assert queued["status"] == "QUEUED"
    assert api.complete_receiving_photo_upload(job_id, db, user) == queued
    job = api.owned_job(db, job_id, user)
    assert [photo["stored_name"] for photo in job.photos] == ["1.jpg", "2.jpg", "3.jpg"]
    job.status = "READY"
    db.commit()
    payload["deliveries"].pop()
    api.save_receiving_photo_drafts(job_id, SaveReceivingPhotoImport.model_validate(payload), db, user)
    assert db.query(DocumentAttachment).count() == 3


def _report_page(rows, *, header_date=None, printed_totals=None, printed_page_number=None):
    return PhotoPageExtraction.model_validate({
        "document_type": "RECEIVING_REPORT",
        "page_content": "ITEM_TABLE",
        "printed_totals": printed_totals, "printed_page_number": printed_page_number,
        "header_delivery_date": header_date,
        "document_date": "2026-03-01" if header_date else None,
        "delivery_date_columns": [],
        "supplier_name": "Fixture Supplier" if header_date else None,
        "delivery_note_number": "RR-123" if header_date else None,
        "warnings": [],
        "lines": [
            {"page": 1, "row_number": row, "description": f"Item {row}",
             "item_code": None, "unit": "PORSI", "unit_from_uom_column": True, "unit_cost": "100",
             "printed_line_dpp": "100", "ppn_amount": "11", "ppn_percent": None, "taxable": True, "ppn_unreadable": False,
             "quantities": [{"delivery_date": "2026-03-03", "quantity": "1", "column": "RECEIVED"}]}
            for row in rows
        ],
    })


def test_worker_resumes_timed_out_page_and_assembles_all_204_rows(photo_import, monkeypatch):
    db, user, job_id, _ = photo_import
    job = api.owned_job(db, job_id, user)
    job.photos = [*job.photos, {**job.photos[1], "path": "tail.jpg"}]
    job.status = "QUEUED"
    db.commit()

    @contextmanager
    def session(_):
        yield db

    attempts = []
    pages = [
        _report_page(range(1, 82), header_date="2026-03-03"),
        _report_page(range(82, 182)),
        _report_page(range(182, 205)),
    ]

    def read(content):
        prompt = content[0]["text"]
        page = int(prompt.rsplit("hoto ", 1)[1].split()[0])
        attempts.append(page)
        if page != 1:
            assert '"header_delivery_date": "2026-03-03"' in prompt
        if attempts == [1, 1, 2]:
            raise httpx.ReadTimeout("simulated timeout")
        return pages[page - 1]

    monkeypatch.setattr(worker, "session_for", session)
    monkeypatch.setattr(worker.settings, "RECEIVING_PHOTO_OPENAI_API_KEY", "fixture-key")
    monkeypatch.setattr(worker, "S3FileStorage", lambda *_: None)
    monkeypatch.setattr(worker, "_image_input", lambda *_: {"type": "input_image"})
    monkeypatch.setattr(worker, "_read_with_openai", read)
    worker.process_next_photo_import()
    assert job.status == "FAILED"
    assert "Page 2 timed out" in job.error_message
    assert list(job.extraction[worker.PAGE_STATE]) == ["1"]
    assert api.get_receiving_photo_import(job_id, db, user)["extraction"] is None
    api.complete_receiving_photo_upload(job_id, db, user)
    worker.process_next_photo_import()
    assert attempts == [1, 1, 2, 2, 2, 3, 3]
    assert job.status == "READY"
    assert [line["row_number"] for line in job.extraction["lines"]] == list(range(1, 205))
    assert [sum(line["page"] == page for line in job.extraction["lines"]) for page in [1, 2, 3]] == [81, 100, 23]
    assert job.extraction["header_delivery_date"] == "2026-03-03"
    assert job.extraction["suggested_receiving_date"] == "2026-03-03"
    assert job.extraction["warnings"] == []


def test_row_check_withholds_values_when_coherent_neighbor_row_was_read():
    first = _report_page([138, 139])
    check = _report_page([138, 139])
    shifted = first.lines[0].model_copy(update={
        "quantities": [first.lines[0].quantities[0].model_copy(update={"quantity": "180"})],
        "unit_cost": "15000", "printed_line_dpp": "2700000", "ppn_amount": "0",
    })
    original = check.lines[0].model_copy(update={
        "quantities": [check.lines[0].quantities[0].model_copy(update={"quantity": "700"})],
        "unit_cost": "1500", "printed_line_dpp": "1050000", "ppn_amount": "115500",
    })
    result = compare_photo_page_rows(
        first.model_copy(update={"lines": [shifted, first.lines[1]]}),
        check.model_copy(update={"lines": [original, check.lines[1]]}),
    )
    assert result.lines[0].row_number == 138
    assert result.lines[0].unit_cost is None
    assert result.lines[0].quantities[0].quantity is None
    assert result.lines[0].ppn_unreadable is True
    assert result.lines[1] == first.lines[1]
    assert result.warnings == [
        "Conflicting values on rows 138 (price, quantity, PPN). Check these fields against the photo."
    ]


def test_sparse_secondary_read_preserves_all_204_receiving_rows():
    pages = []
    for numbers in (range(1, 82), range(82, 182), range(182, 205)):
        first = _report_page(numbers)
        check = first.model_copy(update={"lines": [
            line.model_copy(update={
                "description": None, "unit": None, "printed_line_dpp": None, "ppn_amount": None,
                "quantities": [line.quantities[0].model_copy(update={"quantity": "1.00", "delivery_date": None})],
            })
            for line in first.lines[:-1]
        ]})
        pages.append(compare_photo_page_rows(first, check))
    assembled = assemble_photo_pages(pages)
    assert len(assembled["lines"]) == 204
    assert assembled["warnings"] == []
    assert all(row["unit_cost"] == "100" and row["quantities"][0]["quantity"] == "1" for row in assembled["lines"])
    assert all(row["ppn_rate"] == "11.00" for row in assembled["lines"])


def test_shared_printed_amount_can_confirm_the_correct_quantity():
    page = _report_page([1])
    source = page.lines[0].model_copy(update={"printed_line_dpp": "400", "ppn_amount": "44"})
    check = source.model_copy(update={
        "quantities": [source.quantities[0].model_copy(update={"quantity": "4.00"})],
    })
    result = compare_photo_page_rows(page.model_copy(update={"lines": [source]}), page.model_copy(update={"lines": [check]}))
    assert result.warnings == []
    line = review_photo_line(result.lines[0], 1, receiving_report=True)
    assert line["quantities"][0]["quantity"] == "4.00"
    assert line["ppn_rate"] == "11.00"


def test_a_price_conflict_does_not_blank_unchanged_quantity():
    page = _report_page([1])
    source = page.lines[0].model_copy(update={"printed_line_dpp": None})
    check = source.model_copy(update={"unit_cost": "200", "ppn_amount": None})
    result = compare_photo_page_rows(page.model_copy(update={"lines": [source]}), page.model_copy(update={"lines": [check]}))
    assert result.lines[0].unit_cost is None
    assert result.lines[0].quantities == source.quantities
    assert result.lines[0].ppn_amount == source.ppn_amount
    assert "(price)" in result.warnings[0]


@pytest.mark.parametrize(("document_type", "header_date", "expected"), [
    ("PURCHASE_RECEIPT", None, "2026-03-02"),
    ("PURCHASE_ORDER", None, None),
    ("RECEIVING_REPORT", None, None),
    ("RECEIVING_REPORT", "2026-03-03", "2026-03-03"),
])
def test_worker_normalizes_receiving_date_for_different_document_types(document_type, header_date, expected):
    page = _report_page([1])
    line = page.lines[0]
    line = line.model_copy(update={"quantities": [line.quantities[0].model_copy(update={"delivery_date": None})]})
    result = assemble_photo_pages([page.model_copy(update={
        "document_type": document_type, "document_date": "2026-03-02",
        "header_delivery_date": header_date, "lines": [line],
    })])
    assert result["suggested_receiving_date"] == expected


def test_report_review_flags_missing_rows_and_duplicates():
    data = assemble_photo_pages([
        _report_page([1, 3]),
        _report_page([3, 4]),
    ])
    assert any("Duplicate printed row numbers: 3" in warning for warning in data["warnings"])
    assert any("missing from extraction: 2" in warning for warning in data["warnings"])


@pytest.mark.parametrize(("taxable", "amount", "percent", "unreadable", "rate", "needs_review"), [
    (True, "37400", None, False, "11.00", False),
    (False, None, None, False, "0", False),
    (True, None, "11", False, "11", False),
    (True, None, None, False, None, True),
    (None, None, None, True, None, True),
    (False, "37400", None, False, None, True),
    (True, "37400", "10", False, None, True),
    (True, "37401", None, False, None, True),
    (None, None, None, False, None, False),
])
def test_review_uses_line_dpp_and_printed_ppn(taxable, amount, percent, unreadable, rate, needs_review):
    line = PhotoLine(
        page=1, description="Ice Cream Cup", item_code=None, unit="Cup", unit_from_uom_column=True, unit_cost="8500",
        quantities=[{"delivery_date": None, "quantity": "40", "column": "QUANTITY"}],
        taxable=taxable, printed_line_dpp=None, ppn_amount=amount, ppn_percent=percent, ppn_unreadable=unreadable,
    )
    review = review_photo_line(line, 1)
    assert review["ppn_rate"] == rate
    assert review["ppn_needs_review"] is needs_review


def test_read_seven_pages_calculates_line_ppn():
    result = assemble_photo_pages([_report_page([number]) for number in range(1, 8)])
    assert result["line_ppn_read"] is True
    assert [row["page"] for row in result["lines"]] == list(range(1, 8))
    assert [row["ppn_rate"] for row in result["lines"]] == ["11.00"] * 7


@pytest.mark.parametrize("received_qty", ["40", None])
def test_receiving_report_uses_qty_rr_and_does_not_use_brand_as_uom(received_qty):
    line = PhotoLine(
        page=1, description="Ice Cream Walls", item_code=None, unit="WALLS", unit_from_uom_column=False,
        unit_cost="8500", printed_line_dpp="340000", ppn_amount="37400", ppn_percent=None,
        taxable=True, ppn_unreadable=False,
        quantities=[
            {"delivery_date": None, "quantity": "40", "column": "ORDERED"},
            {"delivery_date": None, "quantity": received_qty, "column": "RECEIVED"},
        ],
    )
    result = review_photo_line(line, 1, receiving_report=True)
    assert result["unit"] is None
    assert result["quantities"] == [{"delivery_date": None, "quantity": received_qty, "column": "RECEIVED"}]
    assert result["ppn_rate"] == ("11.00" if received_qty else None)
    ordered_only = line.model_copy(update={"quantities": line.quantities[:1]})
    assert review_photo_line(ordered_only, 1, receiving_report=True)["quantities"][0]["quantity"] is None


def test_invoice_preserves_last_page_totals_and_reports_numbering_errors():
    printed = {"subtotal": "83115930", "ppn": "3018904", "grand_total": "86134834"}
    first = _report_page([1, 3], printed_page_number=1).model_copy(update={"document_type": "SUPPLIER_INVOICE"})
    last = _report_page([3, 4], printed_page_number=1, printed_totals=printed)
    result = assemble_photo_pages([first, last])
    assert result["printed_totals"] == printed
    assert result["printed_page_numbers"] == [1, 1]
    assert result["lines"][-1]["printed_line_dpp"] == "100"
    assert any("Repeated printed page numbers: 1" in warning for warning in result["warnings"])
    assert any("Duplicate printed row numbers: 3" in warning for warning in result["warnings"])
    assert any("missing from extraction: 2" in warning for warning in result["warnings"])


def test_reread_requeues_legacy_ready_job_and_preserves_photos(photo_import):
    db, user, job_id, payload = photo_import
    job = api.owned_job(db, job_id, user)
    original_photos = job.photos
    job.extraction = {"lines": [], "line_ppn_read": True, "receiving_quantity_checked": True}
    db.commit()
    assert api.reread_receiving_photo_import(job_id, db, user)["status"] == "QUEUED"
    assert job.photos == original_photos
    assert api.reread_receiving_photo_import(job_id, db, user)["status"] == "QUEUED"
    job.status = "READY"
    job.extraction = {"line_ppn_read": True, "printed_totals_checked": True, "receiving_quantity_checked": True, "field_reconciliation_checked": True}
    db.commit()
    assert api.reread_receiving_photo_import(job_id, db, user)["status"] == "READY"
    job.status = "SAVED"
    job.extraction = {"lines": []}
    db.commit()
    assert api.reread_receiving_photo_import(job_id, db, user)["status"] == "SAVED"


def test_worker_identifies_incomplete_provider_output(monkeypatch):
    class Storage:
        def open(self, path):
            return BytesIO(path.encode())

    def responses(url, *, headers, json, timeout):
        return httpx.Response(
            status_code=200, request=httpx.Request("POST", url),
            json={"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}},
        )

    monkeypatch.setattr(worker, "S3FileStorage", lambda *_: Storage())
    monkeypatch.setattr(worker.httpx, "post", responses)
    with pytest.raises(worker.PageReadError) as result:
        worker.extract_photos([
            {"path": "header.jpg", "mime_type": "image/jpeg"},
            {"path": "continuation.jpg", "mime_type": "image/jpeg"},
        ])
    message, detail = worker._failure_message(result.value)
    assert "Page 1 reached the model's output limit" in message
    assert "status=incomplete reason=max_output_tokens" in detail
