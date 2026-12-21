"""Presentation-only P&L layout: custom labels, parent groups, order and visibility."""
from datetime import date
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from app.models.sales_transaction import SalesTransaction  # noqa: F401 - register metadata for all models
from app.services.financial_reporting_service import FinancialReportingService
from app.services.profit_loss_delivery import default_layout, deliver, normalize_layout, workbook_sheets
from test_profit_loss_delivery import records, subtotal


def layout_payload():
    return {
        'labels': {
            'REVENUE': 'Operating Revenue',
            'OPERATING_PAYROLL': 'Gaji Operasional',
            'OVERHEAD_PAYROLL': 'Gaji Overhead',
            'NOP': 'Laba Bersih',
        },
        'groups': [
            {'key': 'PAYROLL', 'label': 'Gaji', 'categories': ['OPERATING_PAYROLL', 'OVERHEAD_PAYROLL']},
        ],
        'hidden': ['NONOPERATING_INCOME'],
        'order': [
            'REVENUE', 'COST_OF_REVENUE', 'GROUP:PAYROLL', 'OPERATING_EXPENSE', 'GOI',
            'OVERHEAD_EXPENSE', 'GOP', 'UNDER_EXPENSE', 'TOTAL_DEDUCTIONS', 'NOP',
        ],
    }


def test_default_layout_matches_canonical_statement_and_uses_english_ui_labels(records):
    db, *_ = records
    report = deliver(FinancialReportingService(db), as_of_date=date(2026, 10, 10), report_scope='HOTEL')
    assert report['layout'] == default_layout()
    assert report['layout']['labels']['REVENUE'] == 'Revenue'
    assert report['layout']['labels']['OVERHEAD_PAYROLL'] == 'Overhead Payroll'
    assert [r['key'] for r in report['presentation_rows'] if r['kind'] != 'detail'] == [
        'REVENUE', 'COST_OF_REVENUE', 'OPERATING_PAYROLL', 'OPERATING_EXPENSE', 'GOI',
        'OVERHEAD_PAYROLL', 'OVERHEAD_EXPENSE', 'GOP', 'NONOPERATING_INCOME', 'UNDER_EXPENSE',
        'TOTAL_DEDUCTIONS', 'NOP',
    ]


def test_custom_layout_groups_categories_without_changing_accounting_totals(records):
    from app.api.v1.financial_reports import ReportSetupInput, save_setup, setup
    db, *_ = records
    user = SimpleNamespace(id=1, roles=[])
    before = deliver(FinancialReportingService(db), as_of_date=date(2026, 10, 10), report_scope='HOTEL')
    save_setup(ReportSetupInput(profit_loss_layout=layout_payload()), 'PROFIT_LOSS', db, user)
    saved = setup(db, user)
    assert saved['profit_loss_layout']['groups'][0]['label'] == 'Gaji'
    assert saved['category_options']['OVERHEAD_PAYROLL'] == 'Gaji Overhead'
    report = deliver(FinancialReportingService(db), as_of_date=date(2026, 10, 10), report_scope='HOTEL')
    rows = report['presentation_rows']
    group = next(row for row in rows if row['key'] == 'GROUP:PAYROLL')
    assert group['kind'] == 'group'
    assert group['label'] == 'Gaji'
    assert group['categories'] == ['OPERATING_PAYROLL', 'OVERHEAD_PAYROLL']
    # Group appears before its child categories; children keep their own labels.
    group_index = rows.index(group)
    assert rows[group_index + 1]['key'] == 'OPERATING_PAYROLL'
    assert rows[group_index + 1]['label'] == 'Gaji Operasional'
    assert any(row['key'] == 'OVERHEAD_PAYROLL' and row['label'] == 'Gaji Overhead' for row in rows)
    assert next(row for row in rows if row['key'] == 'REVENUE')['label'] == 'Operating Revenue'
    assert next(row for row in rows if row['key'] == 'NOP')['label'] == 'Laba Bersih'
    assert not any(row['key'] == 'NONOPERATING_INCOME' for row in rows)
    # Presentation changes never alter the computed statement values.
    for key in ('GOI', 'GOP', 'NOP'):
        assert subtotal(report, key) == subtotal(before, key)
    # Excel export preserves the standard sheets and adds a layout view when customized.
    sheets = workbook_sheets(report)
    assert sheets[0][0] == 'Summary'
    assert sheets[-1][0] == 'Report Layout'
    layout_rows = sheets[-1][1]
    assert any(row and row[0] == 'Gaji' for row in layout_rows)


def test_layout_validation_rejects_reserved_or_duplicate_mapping(records):
    from app.api.v1.financial_reports import ReportSetupInput, save_setup
    db, *_ = records
    user = SimpleNamespace(id=1, roles=[])
    for bad in (
        {'groups': [{'key': 'GOI', 'label': 'Bad', 'categories': ['OPERATING_PAYROLL']}]},
        {'groups': [
            {'key': 'ONE', 'label': 'One', 'categories': ['OPERATING_PAYROLL']},
            {'key': 'TWO', 'label': 'Two', 'categories': ['OPERATING_PAYROLL']},
        ]},
        {'groups': [{'key': 'EMPTY', 'label': 'Empty', 'categories': []}]},
        {'order': ['NOT_A_SECTION']},
        {'labels': {'UNKNOWN': 'Bad'}},
    ):
        with pytest.raises(HTTPException) as error:
            save_setup(ReportSetupInput(profit_loss_layout=bad), 'PROFIT_LOSS', db, user)
        assert error.value.status_code == 422
    with pytest.raises(HTTPException) as error:
        save_setup(ReportSetupInput(profit_loss_layout=layout_payload()), 'BALANCE_SHEET', db, user)
    assert error.value.status_code == 422


def test_order_keeps_subtotals_after_their_component_categories(records):
    db, *_ = records
    layout = normalize_layout({
        'order': ['NOP', 'GOI', 'REVENUE', 'COST_OF_REVENUE', 'OPERATING_PAYROLL', 'OPERATING_EXPENSE',
                  'OVERHEAD_PAYROLL', 'OVERHEAD_EXPENSE', 'GOP', 'NONOPERATING_INCOME', 'UNDER_EXPENSE', 'TOTAL_DEDUCTIONS'],
    })
    from app.services.profit_loss_delivery import apply_layout
    rows = [
        {'key': 'REVENUE', 'label': 'Revenue', 'kind': 'category', 'periods': {}},
        {'key': 'GOI', 'label': 'GOI', 'kind': 'subtotal', 'periods': {}},
        {'key': 'COST_OF_REVENUE', 'label': 'Cost', 'kind': 'category', 'periods': {}},
        {'key': 'NOP', 'label': 'NOP', 'kind': 'subtotal', 'periods': {}},
    ]
    # Only canonical rows present; dependencies available must be moved ahead of subtotals.
    layout = normalize_layout({'labels': {}, 'groups': [], 'hidden': [], 'order': ['NOP', 'GOI', 'REVENUE', 'COST_OF_REVENUE']})
    ordered = [row['key'] for row in apply_layout(rows, layout)]
    assert ordered.index('GOI') > ordered.index('COST_OF_REVENUE')
    assert ordered.index('NOP') > ordered.index('GOI')


def test_category_mapping_save_preserves_custom_layout(records):
    from app.api.v1.financial_reports import ReportSetupInput, save_setup, setup
    db, _h, _c1, _c2, _d, accounts = records
    user = SimpleNamespace(id=1, roles=[])
    save_setup(ReportSetupInput(profit_loss_layout=layout_payload()), 'PROFIT_LOSS', db, user)
    save_setup(ReportSetupInput(profit_loss_categories={accounts[0].id: 'OPERATING_EXPENSE'}, selected_account_ids=None, header_only=False), 'PROFIT_LOSS', db, user)
    saved = setup(db, user)
    assert saved['profit_loss_layout']['groups'][0]['label'] == 'Gaji'
    assert saved['profit_loss_layout']['labels']['NOP'] == 'Laba Bersih'
    assert saved['profit_loss_categories'][accounts[0].id] == 'OPERATING_EXPENSE'
