"""Explicit SELL tax snapshots and direct PBJT / PPh 23 account resolution."""
from decimal import Decimal
from fastapi import HTTPException
from app.models.chart_of_account import ChartOfAccount
from app.services.direct_coa_service import DirectCoaService


def tax_profile(product):
    pbjt = Decimal(product.pbjt_rate or 0)
    if Decimal(product.sales_ppn_rate or 0) > 0:
        raise HTTPException(409, 'PPN sales profiles require their own posting flow')
    if pbjt > 0:
        return 'PBJT', pbjt
    rate = Decimal(product.tax_rate or 0) if product.is_taxable else Decimal(0)
    return ('PPN' if rate else 'NONE'), rate


def pph23_profile(product):
    """Customer withholding rate; independent from the tax charged on the bill."""
    rate = Decimal(product.pph23_rate or 0)
    if rate < 0 or rate > 100:
        raise HTTPException(409, 'PPh 23 rate must be between 0 and 100')
    return rate


def pbjt_account(db):
    # Explicit mappings take precedence; otherwise use the supplied menu PBJT COA, not electricity PBJT.
    # Never create an account or choose an arbitrary match.
    mapped = DirectCoaService(db).setting_account('POS_PBJT_PAYABLE_ACCOUNT', 'Hutang PBJT')
    if mapped is None:
        mapped = db.query(ChartOfAccount).filter(ChartOfAccount.account_number == '200-400-100').first()
    if mapped is None:
        raise HTTPException(409, 'Existing menu PBJT account 200-400-100 was not found; check its COA or explicit POS_PBJT_PAYABLE_ACCOUNT mapping')
    if not mapped.is_active or not mapped.is_posting or mapped.account_type != 'LIABILITY' or mapped.normal_balance != 'CREDIT':
        raise HTTPException(409, 'Hutang PBJT must be an active credit-balance liability posting account')
    return mapped


def pph23_account(db):
    """Debit-balance tax asset that holds customer withholding until credited."""
    mapped = DirectCoaService(db).setting_account('POS_PPH23_RECEIVABLE_ACCOUNT', 'Pajak PPH 23')
    if mapped is None:
        mapped = db.query(ChartOfAccount).filter(ChartOfAccount.account_number == '100-500-102').first()
    if mapped is None:
        raise HTTPException(409, 'Existing PPh 23 account 100-500-102 was not found; check its COA or explicit POS_PPH23_RECEIVABLE_ACCOUNT mapping')
    if not mapped.is_active or not mapped.is_posting or mapped.account_type != 'ASSET' or mapped.normal_balance != 'DEBIT':
        raise HTTPException(409, 'PPh 23 withholding must use an active debit-balance asset posting account')
    return mapped
