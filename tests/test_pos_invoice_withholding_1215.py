from datetime import date
from decimal import Decimal as D

import pytest
from fastapi import HTTPException

from app.api.v1.ar_invoice_print import invoice as print_invoice, update_document, InvoiceDocument
from app.models.account_receivable import AccountReceivable
from app.models.chart_of_account import ChartOfAccount
from app.models.general_ledger import GeneralLedger
from app.models.journal_line import JournalLine
from app.models.product import Product
from app.schemas.sales_transaction import SalesTransactionCreate, SalesTransactionPost
from app.services.sales_transaction_service import SalesTransactionService as Service
from test_finance_delivery_1007 import db, ADMIN
from test_pos_ar_invoices import invoice_setup


def withholding_account(s):
    row = ChartOfAccount(account_number='100-500-102', account_name='Pajak PPH 23',
        account_type='ASSET', normal_balance='DEBIT', is_posting=True, is_active=True)
    s.add(row); s.commit()
    return row


def cash_service_product(s):
    row = Product(code='TEST-CASH', name='Cash Sales Medical', group_code='5', group_name='FOOD',
        subgroup_code='', subgroup_name='', uom='PORSI', usage_uom='PORSI', conversion=1,
        item_type='SELL', inventory_treatment='NON_STOCK', catalog_type='CATERING',
        selling_price=50000, service_charge_rate=0, pbjt_rate=0, pph23_rate=0,
        is_taxable=False, is_active=True)
    s.add(row); s.commit()
    return row


def new_invoice(s, customer, location_id, department_id, product, **overrides):
    values = dict(transaction_type='INVOICE', location_id=location_id, department_id=department_id,
        customer_id=customer.id, invoice_due_date=date(2026, 3, 12), sale_date=date(2026, 1, 31),
        items=[dict(product_id=product.id, quantity=1, unit_price=100000,
                    description='Catering Bld 01-15 Jan 2026')])
    values.update(overrides)
    return Service.create(s, data=SalesTransactionCreate(**values), user=ADMIN)


def test_invoice_withholding_posts_tax_asset_and_net_receivable(db, monkeypatch):
    s, source, customer, ar_account, base, liability = invoice_setup(db, monkeypatch)
    pph_asset = withholding_account(s)
    product = source.lines[0].product
    product.pph23_rate = 2
    s.commit()

    tx = new_invoice(s, customer, source.location_id, source.department_id, product,
                     invoice_date=date(2026, 2, 10))
    assert tx.subtotal == D('100000') and tx.tax_amount == D('10000')
    assert tx.pph23_amount == D('2000') and tx.total_amount == D('108000')
    assert tx.lines[0].pph23_rate == 2 and tx.lines[0].pph23_amount == D('2000')

    Service.post(s, transaction_id=tx.id, data=SalesTransactionPost(), user=ADMIN)
    ar = s.query(AccountReceivable).filter_by(source_sale_id=tx.id).one()
    assert ar.amount == D('108000') and ar.outstanding_amount == D('108000')
    assert ar.invoice_date == date(2026, 2, 10) and ar.due_date == date(2026, 3, 12)

    entries = {line.account_id: (line.debit, line.credit) for line in s.query(JournalLine).all()}
    assert entries[ar_account.id] == (D('108000'), D('0'))
    assert entries[pph_asset.id] == (D('2000'), D('0'))
    assert entries[base[0].id] == (D('0'), D('100000'))
    assert entries[liability.id] == (D('0'), D('10000'))
    assert sum(line.debit for line in s.query(JournalLine)) == sum(line.credit for line in s.query(JournalLine)) == D('110000')
    assert s.query(GeneralLedger).count() == 4

    printed = print_invoice(ar.id, s, ADMIN)
    assert printed['print_ready'] and printed['amount'] == D('108000')
    assert printed['document']['withholding_amount'] == '2000.00'
    assert printed['document']['tax_amount'] == '10000.00'


def test_withholding_is_per_line_and_ignores_cash_sale_lines(db, monkeypatch):
    s, source, customer, _, _, _ = invoice_setup(db, monkeypatch)
    withholding_account(s)
    product = source.lines[0].product
    product.pph23_rate = 2
    s.commit()
    cash = cash_service_product(s)
    tx = new_invoice(s, customer, source.location_id, source.department_id, product,
        items=[dict(product_id=product.id, quantity=1, unit_price=100000,
                    description='Catering Bld 01-15 Jan 2026'),
               dict(product_id=cash.id, quantity=1, unit_price=50000,
                    description='Cash Sales Medical Jan 2026')])
    assert tx.lines[0].pph23_amount == D('2000') and tx.lines[1].pph23_amount == D('0')
    assert tx.pph23_amount == D('2000')
    assert tx.subtotal == D('150000') and tx.tax_amount == D('10000') and tx.total_amount == D('158000')


def test_pos_sale_rejects_a_withholding_item(db, monkeypatch):
    from test_pos_sell_catalog_1021 import products
    s, unit, loc, dept, _ = db
    product, _, _ = products(s)
    product.pph23_rate = 2
    s.commit()
    with pytest.raises(HTTPException) as error:
        Service.create(s, data=SalesTransactionCreate(location_id=loc.id, department_id=dept.id,
            sale_date=date(2026, 1, 5), items=[dict(product_id=product.id, quantity=1)]), user=ADMIN)
    assert error.value.status_code == 422


def test_missing_pph23_account_blocks_posting_and_keeps_draft(db, monkeypatch):
    s, source, customer, _, _, _ = invoice_setup(db, monkeypatch)
    product = source.lines[0].product
    product.pph23_rate = 2
    s.commit()
    tx = new_invoice(s, customer, source.location_id, source.department_id, product)
    with pytest.raises(HTTPException) as error:
        Service.post(s, transaction_id=tx.id, data=SalesTransactionPost(), user=ADMIN)
    assert error.value.status_code == 409
    assert tx.status == 'DRAFT' and not s.query(GeneralLedger).count()


def test_invoice_without_withholding_keeps_sale_date_as_ar_date(db, monkeypatch):
    s, source, customer, _, _, _ = invoice_setup(db, monkeypatch)
    Service.post(s, transaction_id=source.id, data=SalesTransactionPost(), user=ADMIN)
    ar = s.query(AccountReceivable).filter_by(source_sale_id=source.id).one()
    assert ar.invoice_date == source.sale_date and ar.amount == D('110000')


def test_print_withholding_must_match_posted_amount(db, monkeypatch):
    s, source, customer, _, _, _ = invoice_setup(db, monkeypatch)
    withholding_account(s)
    product = source.lines[0].product
    product.pph23_rate = 2
    s.commit()
    tx = new_invoice(s, customer, source.location_id, source.department_id, product)
    Service.post(s, transaction_id=tx.id, data=SalesTransactionPost(), user=ADMIN)
    ar = s.query(AccountReceivable).filter_by(source_sale_id=tx.id).one()
    payload = print_invoice(ar.id, s, ADMIN)['document']
    with pytest.raises(HTTPException) as error:
        update_document(ar.id, InvoiceDocument(**{**payload, 'withholding_amount': '999.00'}), s, ADMIN)
    assert error.value.status_code == 422
    saved = update_document(ar.id, InvoiceDocument(**payload), s, ADMIN)
    assert saved['withholding_amount'] == '2000.00'
