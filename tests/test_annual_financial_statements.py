import asyncio
from datetime import date
from io import BytesIO

from openpyxl import load_workbook

from app.api.v1.financial_reports import annual_statements
from app.models.chart_of_account import ChartOfAccount
from app.models.journal_entry import JournalEntry
from app.models.journal_line import JournalLine
from app.models.opening_balance import OpeningBalance
from app.services.annual_financial_statements import AnnualFinancialStatements
from test_organization_and_asset_delivery import ADMIN, db


def test_annual_statements_reconcile_and_preserve_missing_comparison(db):
    accounts = (
        (10, "100-100-100", "Kas", "ASSET", "DEBIT", "CURRENT_ASSET", None, "CASH"),
        (11, "100-200-100", "Piutang usaha", "ASSET", "DEBIT", "CURRENT_ASSET", "OPERATING", "OTHER"),
        (12, "100-800-100", "Aset tetap", "ASSET", "DEBIT", "NON_CURRENT_ASSET", "INVESTING", "OTHER"),
        (13, "200-700-100", "Pinjaman bank", "LIABILITY", "CREDIT", "NON_CURRENT_LIABILITY", "FINANCING", "OTHER"),
        (14, "300-100-100", "Modal saham", "EQUITY", "CREDIT", "EQUITY", None, "OTHER"),
        (15, "400-100-100", "Pendapatan usaha", "REVENUE", "CREDIT", "OPERATING_REVENUE", "OPERATING", "OTHER"),
        (16, "700-500-100", "Beban Pajak Penghasilan Badan", "EXPENSE", "DEBIT", "OTHER_EXPENSE", "OPERATING", "OTHER"),
        (17, "300-300-100", "Laba ditahan", "EQUITY", "CREDIT", "EQUITY", None, "OTHER"),
        (18, "300-400-100", "Surplus revaluasi aset tetap", "EQUITY", "CREDIT", "EQUITY", None, "OTHER"),
    )
    for aid, code, name, kind, side, group, cash_group, subtype in accounts:
        db.add(ChartOfAccount(id=aid, account_number=code, account_name=name, account_type=kind,
            normal_balance=side, financial_statement_group=group, cash_flow_category=cash_group,
            account_subtype=subtype))
    db.get(ChartOfAccount, 2).financial_statement_group = "OPERATING_EXPENSE"
    db.get(ChartOfAccount, 3).financial_statement_group = "NON_CURRENT_ASSET"
    db.flush()
    for aid, side in ((10, "DEBIT"), (14, "CREDIT")):
        db.add(OpeningBalance(fiscal_year=2026, account_id=aid, location_id=1, balance_type=side, amount=100))

    def journal(number, location, lines, reference="MANUAL", year=2026):
        db.add(JournalEntry(journal_number=number, posting_date=date(year, 10, 10), status="POSTED",
                            location_id=location, reference_type=reference, reference_id=0,
                            lines=[JournalLine(account_id=aid, debit=d, credit=c) for aid, d, c in lines]))

    journal("SALE", 1, [(10, 70, 0), (11, 30, 0), (15, 0, 100)])
    journal("TAX", 1, [(16, 10, 0), (10, 0, 10)])
    journal("ASSET", 1, [(12, 40, 0), (10, 0, 40)])
    journal("DEPRECIATION", 1, [(2, 5, 0), (3, 0, 5)])
    journal("LOAN", 1, [(10, 50, 0), (13, 0, 50)])
    journal("OTHER-LOCATION", 2, [(10, 900, 0), (15, 0, 900)])
    journal("CLOSE", 1, [(15, 100, 0), (2, 0, 5), (16, 0, 10), (17, 0, 85)], "YEAR_END")
    db.commit()
    end = date(2026, 12, 31)
    report = AnnualFinancialStatements(db).build(end, dict(location_id=1, business_unit_id=None, department_id=None))
    statements = report["reports"]

    def values(statement, key):
        return next(row["values"] for row in statements[statement]["rows"] if row["key"] == key)

    assert values("position", "ASSETS:total") == [235, None]
    assert values("position", "financing:total") == [235, None]
    assert values("income", "pretax") == [95, None]
    assert values("income", "comprehensive") == [85, None]
    assert values("equity", "2026:closing") == [100, 0, 85, 0, 185]
    assert values("cash", "operating_total") == [60, None]
    assert values("cash", "INVESTING:total") == [-40, None]
    assert values("cash", "FINANCING:total") == [50, None]
    assert values("cash", "opening") == [100, None]
    assert values("cash", "closing") == [170, None]
    assert not any(row["key"] in ("reconciliation", "operating_bridge") for row in statements["cash"]["rows"])
    assert any("2025" in notice for notice in report["notices"])
    assert db.query(JournalEntry).count() == 7

    # The UI and Excel endpoint apply the same scope and use the same source rows.
    params = dict(as_of_date=end, location_id=1, db=db, user=ADMIN)
    result = annual_statements(**params)
    assert result["reports"]["income"]["columns"] == ["2026", "2025"]
    output = annual_statements(export=True, **params)

    async def collect_workbook():
        return b"".join([chunk async for chunk in output.body_iterator])

    book = load_workbook(BytesIO(asyncio.run(collect_workbook())))
    assert book.sheetnames[:4] == ["Posisi Keuangan", "Penghasilan Komprehensif", "Perubahan Ekuitas", "Arus Kas"]
    assert next(row[1] for row in book["Arus Kas"].values if row[0] == "Saldo akhir kas dan setara kas") == 170
    assert output.headers["content-disposition"] == 'attachment; filename="laporan-keuangan-2026-12-31.xlsx"'

    for aid, side in ((10, "DEBIT"), (14, "CREDIT")):
        db.add(OpeningBalance(fiscal_year=2025, account_id=aid, location_id=1, balance_type=side, amount=75))
    journal("PRIOR-YEAR-SALE", 1, [(10, 25, 0), (15, 0, 25)], year=2025)
    journal("REVALUATION", 1, [(12, 20, 0), (18, 0, 20)])
    journal("RESERVE-TRANSFER", 1, [(18, 5, 0), (17, 0, 5)])
    db.commit()
    comparison = annual_statements(**params)["reports"]
    income = next(row for row in comparison["income"]["rows"] if row["key"] == "comprehensive")
    assert income["values"] == ["105.00", "25.00"]
    equity = next(row for row in comparison["equity"]["rows"] if row["key"] == "2026:closing")
    assert equity["values"] == ["100.00", "0.00", "90.00", "15.00", "205.00"]
