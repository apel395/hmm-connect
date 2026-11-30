"""Per-document receiving discount COA override."""
from decimal import Decimal
from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext

from app.models.accounting_setting import AccountingSetting
from app.models.chart_of_account import ChartOfAccount
from app.models.journal_entry import JournalEntry
from app.models.supplier_invoice import SupplierInvoice
from app.services.goods_receipt_service import GoodsReceiptService
from test_catering_receiving_billing_1030 import _setup, create
from test_stock_opname_functional import stock_db


def test_receiving_discount_account_migration_emits_both_tables():
    path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "20261128_receiving_discount_account.py"
    spec = spec_from_file_location("migration_receiving_discount_account_1128", path)
    module = module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    assert module.down_revision == "20261105_pos_guests"

    statements = StringIO()
    context = MigrationContext.configure(
        url="postgresql://",
        opts={"as_sql": True, "output_buffer": statements},
    )
    with Operations.context(context):
        module.upgrade()
    sql = statements.getvalue().lower()
    for table in ("goods_receipts", "supplier_invoices"):
        assert f"alter table {table}" in sql
    assert sql.count("add column discount_account_id") == 2
    assert sql.count("chart_of_accounts") >= 2


def _complete_discount_receipt(data, account_id):
    db, _, user, products, _, _, _ = data
    for product in products:
        product.catalog_type = "CATERING"
    db.commit()
    receipt = create(data)
    receipt.supplier_invoice_number = "VENDOR-DISC-1128"
    receipt.supplier_invoice_date = GoodsReceiptService.business_date(receipt.received_at)
    receipt.supplier_invoice_due_date = receipt.supplier_invoice_date
    receipt.discount_amount = Decimal("1.00")
    receipt.discount_account_id = account_id
    receipt.supplier_document_total = receipt.subtotal + receipt.tax_amount - Decimal("1.00")
    db.commit()
    GoodsReceiptService.post(db, receipt_id=receipt.id, user=user)
    invoice = db.query(SupplierInvoice).filter_by(goods_receipt_id=receipt.id).one()
    journal = db.query(JournalEntry).filter_by(reference_type="SUPPLIER_INVOICE", reference_id=invoice.id).one()
    return invoice, journal


def test_receiving_discount_account_override_reaches_invoice_journal(stock_db):
    data = _setup(stock_db)
    db = data[0]
    override = ChartOfAccount(
        account_number="410-991-1128", account_name="Override purchase discount",
        account_type="EXPENSE", normal_balance="CREDIT", is_posting=True, is_active=True,
    )
    db.add(override)
    db.commit()

    invoice, journal = _complete_discount_receipt(data, override.id)
    assert invoice.discount_account_id == override.id
    assert any(
        line.account_id == override.id and Decimal(line.credit or 0) == Decimal("1.00")
        for line in journal.lines
    )


def test_receiving_discount_account_falls_back_to_global_setting(stock_db):
    data = _setup(stock_db)
    db = data[0]
    global_account_id = db.query(AccountingSetting).filter_by(
        setting_key="PURCHASE_DISCOUNT_ACCOUNT"
    ).one().account_id

    invoice, journal = _complete_discount_receipt(data, global_account_id)
    assert invoice.discount_account_id == global_account_id
    receipt = invoice.goods_receipt
    assert receipt.total_amount == receipt.subtotal + receipt.tax_amount
    assert invoice.total_amount == receipt.total_amount - Decimal("1.00")
    assert any(
        line.account_id == global_account_id and Decimal(line.credit or 0) == Decimal("1.00")
        for line in journal.lines
    )
