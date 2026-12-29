from datetime import date
from decimal import Decimal

import pytest
from fastapi import HTTPException

from app.api.v1 import supplier_invoices
from app.models.journal_entry import JournalEntry
from app.models.supplier import Supplier
from app.schemas.supplier_invoice import SupplierInvoiceInput
from app.services import supplier_invoice_service
from test_finance_delivery_1007 import ADMIN, db


@pytest.fixture
def service_setup(db, monkeypatch):
    session, unit, location, department, accounts = db
    supplier = Supplier(code="SVC-1", name="Service Vendor", payable_account_id=accounts[3].id)
    session.add(supplier)
    session.commit()
    monkeypatch.setattr(supplier_invoice_service, "record_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(supplier_invoices, "record_audit", lambda *args, **kwargs: None)
    return session, unit, location, department, accounts, supplier


def service_payload(unit, location, department, accounts, supplier, **overrides):
    values = {
        "supplier_id": supplier.id,
        "supplier_invoice_number": "SVC-INV-001",
        "business_unit_id": unit.id,
        "department_id": department.id,
        "location_id": location.id,
        "invoice_date": date(2026, 1, 5),
        "due_date": date(2026, 2, 4),
        "source_type": "SERVICE",
        "notes": "Monthly internet service",
        "lines": [{
            "description": "Monthly internet service",
            "quantity": Decimal("1"),
            "unit_price": Decimal("250000"),
            "account_id": accounts[1].id,
        }],
    }
    values.update(overrides)
    return SupplierInvoiceInput(**values)


def test_service_invoice_creates_verifies_and_generates_payable_journal(service_setup):
    session, unit, location, department, accounts, supplier = service_setup
    payload = service_payload(unit, location, department, accounts, supplier)

    created = supplier_invoices.create(payload, db=session, user=ADMIN)

    assert created["source_type"] == "SERVICE"
    assert created["status"] == "DRAFT"
    assert created["purchase_order_id"] is None and created["goods_receipt_id"] is None
    assert created["lines"][0]["account_id"] == accounts[1].id
    assert created["lines"][0]["account_code"] == "700-1"
    assert created["three_way_match"]["status"] == "NOT_APPLICABLE"
    assert created["allowed_actions"]["can_verify"] is True

    verified = supplier_invoices.verify(created["id"], db=session, user=ADMIN)

    assert verified["status"] == "VERIFIED"
    journal = session.query(JournalEntry).one()
    assert journal.reference_type == "SUPPLIER_INVOICE"
    assert journal.status == "DRAFT"
    debit = sum(Decimal(line.debit or 0) for line in journal.lines)
    credit = sum(Decimal(line.credit or 0) for line in journal.lines)
    assert debit == Decimal("250000") == credit
    assert any(line.account_id == accounts[1].id and Decimal(line.debit or 0) == Decimal("250000") for line in journal.lines)
    assert any(line.account_id == accounts[3].id and Decimal(line.credit or 0) == Decimal("250000") for line in journal.lines)

    printed = supplier_invoices.printable(created["id"], db=session, user=ADMIN)
    assert printed["document_type"] == "Service Invoice"


def test_service_invoice_rejects_receiving_links(service_setup):
    session, unit, location, department, accounts, supplier = service_setup
    payload = service_payload(unit, location, department, accounts, supplier, purchase_order_id=999)

    with pytest.raises(HTTPException) as error:
        supplier_invoices.create(payload, db=session, user=ADMIN)

    assert error.value.status_code == 422
    assert error.value.detail["code"] == "SERVICE_SOURCE_NOT_ALLOWED"


def test_service_invoice_rejects_stock_item_line(service_setup):
    session, unit, location, department, accounts, supplier = service_setup
    payload = service_payload(
        unit, location, department, accounts, supplier,
        lines=[{
            "description": "Stock-linked service line",
            "quantity": 1,
            "unit_price": 100,
            "product_id": 5,
            "account_id": accounts[1].id,
        }],
    )

    with pytest.raises(HTTPException) as error:
        supplier_invoices.create(payload, db=session, user=ADMIN)

    assert error.value.status_code == 422
    assert error.value.detail["code"] == "SERVICE_LINE_INVENTORY_LINK"


def test_service_invoice_requires_valid_expense_or_asset_account(service_setup):
    session, unit, location, department, accounts, supplier = service_setup
    missing = service_payload(
        unit, location, department, accounts, supplier,
        lines=[{"description": "No account", "quantity": 1, "unit_price": 100}],
    )
    with pytest.raises(HTTPException) as error:
        supplier_invoices.create(missing, db=session, user=ADMIN)
    assert error.value.status_code == 422
    assert error.value.detail["code"] == "SERVICE_ACCOUNT_REQUIRED"

    bank = service_payload(
        unit, location, department, accounts, supplier,
        supplier_invoice_number="SVC-INV-002",
        lines=[{"description": "Petty cash is not an expense", "quantity": 1, "unit_price": 100, "account_id": accounts[2].id}],
    )
    with pytest.raises(HTTPException) as error:
        supplier_invoices.create(bank, db=session, user=ADMIN)
    assert error.value.status_code == 422
    assert error.value.detail["code"] == "SERVICE_ACCOUNT_INVALID"
