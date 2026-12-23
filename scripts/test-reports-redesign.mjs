/** Focused browser QA for compact workspaces, unified reports, Excel and contextual COA mapping. Read-only API fixtures. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const root = process.cwd();
const suffix = `.qa-reports-redesign-${process.pid}`;
const port = 5196;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
let browser;

const amounts = { current: '1250000.00', budget: '1000000.00', last_month: '1100000.00', last_year: '900000.00', variance: '250000.00', movement: '150000.00' };
const periods = { MTD: amounts, YTD: amounts };
const accounts = [
  { id: 10, code: '500-100', name: 'Operational Expense', type: 'EXPENSE', normal_balance: 'DEBIT', parent_id: null, is_posting: true },
  { id: 20, code: '400-100', name: 'Food Revenue', type: 'REVENUE', normal_balance: 'CREDIT', parent_id: null, is_posting: true },
  { id: 30, code: '500-200', name: 'Direct Purchase Expense', type: 'EXPENSE', normal_balance: 'DEBIT', parent_id: null, is_posting: true },
  { id: 40, code: '100-300-100', name: 'Inventory Food', type: 'ASSET', normal_balance: 'DEBIT', parent_id: null, is_posting: true },
  { id: 50, code: '100-600-100', name: 'Kitchen Equipment', type: 'ASSET', normal_balance: 'DEBIT', parent_id: null, is_posting: true },
];
const lookup = accounts.map((a) => ({ id: a.id, account_code: a.code, account_name: a.name, account_type: a.type, normal_balance: a.normal_balance, account_number: a.code, is_active: true, is_posting: true }));
const units = [{ id: 1, name: 'Hotel' }, { id: 2, name: 'Catering' }];
const locations = [{ id: 8, code: 'HOTEL', name: 'Hotel Pekanbaru', business_unit_id: 1, is_active: true }];
const journalRows = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1, journal_number: `MAN-202612-${String(i + 1).padStart(4, '0')}`, journal_date: '2026-12-15', reference_type: 'MANUAL', reference_number: `DOC-${i + 1}`,
  description: `Journal line ${i + 1}`, status: 'POSTED', total_debit: 125000, total_credit: 125000, difference: 0,
  business_unit_name: 'Hotel', location_name: 'Hotel Pekanbaru', department_name: 'Finance', created_by_name: 'QA',
  allowed_actions: {},
}));
const ledgerRows = Array.from({ length: 50 }, (_, i) => ({
  id: i + 1, posting_date: '2026-12-15', journal_id: i + 1, journal_number: `MAN-202612-${i + 1}`, account_id: 40, account_code: '100-300-100', account_name: 'Inventory Food',
  description: `Receiving ${i + 1}`, reference_number: `GR-${i + 1}`, reference_type: 'GOODS_RECEIPT', debit: 125000, credit: 0, balance: (i + 1) * 125000,
  location_name: 'Hotel Pekanbaru', department_name: 'Finance',
}));
const inventoryRows = Array.from({ length: 50 }, (_, i) => ({
  id: i + 1, product_code: `1-${500001 + i}`, product_name: `Fresh Vegetable ${i + 1}`, warehouse_id: 1, warehouse_name: 'Main warehouse', uom: 'KG',
  quantity: 100 - i, minimum_stock: 10, unit_cost: 25000, stock_value: (100 - i) * 25000, inventory_account_id: 40, inventory_account_code: '100-300-100', inventory_account_name: 'Inventory Food',
}));
const periodItems = Array.from({ length: 160 }, (_, i) => ({
  id: i + 1, product_code: `1-${500001 + i}`, product_name: `Fresh Vegetable ${i + 1}`, product_id: i + 1, warehouse: 'Main warehouse', warehouse_id: 1, uom: 'KG',
  inventory_account_id: 40, inventory_account_code: '100-300-100', inventory_account_name: 'Inventory Food',
  opening_quantity: 100, in_quantity: 10, out_quantity: 5, closing_quantity: 105,
  opening_value: '1000000.00', in_value: '250000.00', out_value: '125000.00', closing_value: '1125000.00',
}));
const report = () => ({
  rows: [
    { account_id: 10, account_code: '500-100', account_name: 'Operational Expense', account_ids: [10], section: 'EXPENSES', periods },
    { account_id: 20, account_code: '400-100', account_name: 'Food Revenue', account_ids: [20], section: 'REVENUE', periods },
  ],
  scope: { location_id: null, business_unit_id: null, department_id: null },
  scope_labels: {},
  periods: { MTD: { current: ['2026-12-01', '2026-12-31'] }, YTD: { current: ['2026-01-01', '2026-12-31'] } },
  section_totals: Object.fromEntries(['REVENUE', 'COST_OF_REVENUE', 'EXPENSES', 'ASSETS', 'LIABILITIES', 'EQUITY'].map((s) => [s, { MTD: amounts, YTD: amounts }])),
  presentation_rows: [
    { key: 'REVENUE', label: 'Revenue', kind: 'category', account_ids: [20], member_keys: ['REVENUE'], periods },
    { key: 'COST_OF_REVENUE', label: 'Cost of Revenue', kind: 'category', account_ids: [10], periods },
    { key: 'OPERATIONAL_EXPENSE', label: 'Operational Expense', kind: 'category', account_ids: [10], member_keys: ['OPERATIONAL_EXPENSE'], periods },
    { key: 'GOP', label: 'Gross Operating Profit', kind: 'subtotal', account_ids: [10, 20], periods },
    { key: 'NOP', label: 'Net Operating Profit', kind: 'subtotal', account_ids: [10, 20], periods },
  ],
  related_accounts: [
    { account_id: 10, account_code: '500-100', account_name: 'Operational Expense', presentation_key: 'OPERATIONAL_EXPENSE', category: 'OPERATIONAL_EXPENSE', periods },
    { account_id: 20, account_code: '400-100', account_name: 'Food Revenue', presentation_key: 'REVENUE', category: 'REVENUE', periods },
  ],
  comparison_available: { MTD: {}, YTD: {} },
  balance_control: { balanced: true },
});
const defaultLayout = {
  labels: { REVENUE: 'Revenue', COST_OF_REVENUE: 'Cost of Revenue', OPERATING_PAYROLL: 'Operating Payroll', OPERATING_EXPENSE: 'Operating Expenses', GOI: 'Gross Operating Income', OVERHEAD_PAYROLL: 'Overhead Payroll', OVERHEAD_EXPENSE: 'Overhead Expenses', GOP: 'Gross Operating Profit', NONOPERATING_INCOME: 'Non-operating Income', UNDER_EXPENSE: 'Other Expenses', TOTAL_DEDUCTIONS: 'Total Deductions', NOP: 'Net Operating Profit', UNCLASSIFIED: 'Unclassified Expenses' },
  groups: [], hidden: [],
  order: ['REVENUE', 'COST_OF_REVENUE', 'OPERATING_PAYROLL', 'OPERATING_EXPENSE', 'GOI', 'OVERHEAD_PAYROLL', 'OVERHEAD_EXPENSE', 'GOP', 'NONOPERATING_INCOME', 'UNDER_EXPENSE', 'TOTAL_DEDUCTIONS', 'NOP'],
};
const reportWithLayout = (layout) => {
  const base = report();
  const label = (key, fallback) => layout.labels?.[key] ?? fallback;
  const rows = base.presentation_rows.map(row => ({ ...row, label: label(row.key, row.label) }));
  const group = layout.groups?.[0];
  if (!group) return { ...base, presentation_rows: rows };
  const children = rows.filter(row => group.categories.includes(row.key));
  const remaining = rows.filter(row => !group.categories.includes(row.key));
  const extra = group.categories.filter(code => !rows.some(row => row.key === code)).map(code => ({
    key: code, label: label(code, code.replaceAll('_', ' ')), kind: 'category', account_ids: [10], periods,
  }));
  const insertAt = Math.max(0, remaining.findIndex(row => row.key === 'OPERATIONAL_EXPENSE'));
  remaining.splice(insertAt, 0, {
    key: `GROUP:${group.key}`, label: group.label, kind: 'group', categories: group.categories,
    account_ids: children.flatMap(row => row.account_ids), periods,
  }, ...children, ...extra);
  return { ...base, presentation_rows: remaining };
};
const setup = {
  profit_loss_categories: { 10: 'OPERATIONAL_EXPENSE' },
  category_options: { OPERATIONAL_EXPENSE: 'Operational expense', GOI: 'Gross operating income', COST_OF_REVENUE: 'Cost of revenue' },
  profit_loss_layout: defaultLayout,
  profit_loss_layout_defaults: defaultLayout,
  accounts,
  settings: [{ report_type: 'PROFIT_LOSS', selected_account_ids: null, header_only: false }],
  current_year_earnings_account_id: null,
};
const categoryTree = {
  groups: [{
    id: 1, code: 'FOOD', name: 'Food', usage_count: 5,
    rule: { id: null, inventory_treatment: null, expense_account: null, inventory_account: null, asset_account: null, is_active: false, notes: null },
    subgroups: [{
      id: 11, code: 'VEG', name: 'Vegetables', usage_count: 5,
      rule: {
        id: 7, inventory_treatment: 'STOCK',
        expense_account: { id: 30, account_code: '500-200', account_name: 'Direct Purchase Expense' },
        inventory_account: { id: 40, account_code: '100-300-100', account_name: 'Inventory Food' },
        asset_account: { id: 50, account_code: '100-600-100', account_name: 'Kitchen Equipment' },
        is_active: true, notes: null,
      },
    }],
  }],
};
const receipts = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, receipt_number: `RR-${1000 + i}`, received_at: '2026-12-15T08:00:00Z', purchase_order_number: `PO-${2000 + i}`, supplier_name: 'Supplier A',
  location_name: 'Hotel Pekanbaru', department_name: 'Kitchen', destination_type: 'WAREHOUSE', warehouse_name: 'Main warehouse',
  status: 'POSTED', approval_status: 'APPROVED', total_amount: 125000, allowed_actions: {},
}));

function paginate(rows, url, extras = {}) {
  const size = Number(url.searchParams.get('page_size') || 50);
  const page = Number(url.searchParams.get('page') || 1);
  return { items: rows.slice((page - 1) * size, page * size), total_items: rows.length, total_pages: Math.max(1, Math.ceil(rows.length / size)), page, page_size: size, has_next: page * size < rows.length, has_previous: page > 1, ...extras };
}

const chooseReport = async (target, name) => {
  await target.getByRole('button', { name: 'Choose report', exact: true }).click();
  const popover = target.locator('.report-picker-popover');
  await popover.getByRole('searchbox', { name: 'Search report list' }).fill(name);
  await popover.getByRole('option', { name: new RegExp(name, 'i') }).click();
};

const calls = { puts: [], journalPages: [], inventoryPages: [], requests: [] };

try {
  await writeFile(`${root}/${suffix}.html`, `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${suffix}.tsx"></script></body></html>`);
  await writeFile(`${root}/${suffix}.tsx`, `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import AppLayout from './src/layouts/AppLayout';
import useAuth from './src/store/auth';
import './src/styles/index.css';
import ReportsWorkspacePage from './src/modules/reports/ReportsWorkspacePage';
import ProfitLossPage from './src/modules/finance/financial-statements/ProfitLossPage';
import JournalWorkspacePage from './src/modules/finance/journals/JournalWorkspacePage';
import InventoryReportsPage from './src/modules/warehouse/inventory/pages/InventoryReportsPage';
import InventoryPage from './src/modules/warehouse/inventory/pages/InventoryPage';
import ReceivingPage from './src/modules/purchasing/goods-receipts/pages/ReceivingPage';
import ReportSetupPage from './src/modules/finance/setup/ReportSetupPage';
const restricted = new URLSearchParams(window.location.search).has('restricted');
useAuth.setState({ user: restricted ? { id: 2, full_name: 'Warehouse User', username: 'warehouse', roles: [{ name: 'WAREHOUSE', permissions: ['inventory.view'] }] } : { id: 1, full_name: 'QA Administrator', username: 'qa', roles: [{ name: 'SYSTEM_ADMINISTRATOR' }] }, loading: false, authenticated: true });
function JournalRoutes() { const location = useLocation(); const section = location.pathname.endsWith('/general-ledger') ? 'general-ledger' : location.pathname.endsWith('/trial-balance') ? 'trial-balance' : 'journal'; return <JournalWorkspacePage section={section} />; }
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
window.history.replaceState({}, '', '/reports');
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><BrowserRouter><Routes><Route element={<AppLayout />}>
  <Route path="reports" element={<ReportsWorkspacePage />} />
  <Route path="reports/inventory" element={<InventoryReportsPage />} />
  <Route path="profit-loss" element={<ProfitLossPage />} />
  <Route path="journal" element={<JournalRoutes />} />
  <Route path="journal/general-ledger" element={<JournalRoutes />} />
  <Route path="journal/trial-balance" element={<JournalRoutes />} />
  <Route path="inventory" element={<InventoryPage />} />
  <Route path="receiving" element={<ReceivingPage />} />
  <Route path="finance-setup/reports" element={<ReportSetupPage />} />
</Route></Routes></BrowserRouter></QueryClientProvider>);`);

  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += String(d); });
  await Promise.race([
    new Promise((resolve, reject) => { server.stdout.on('data', (d) => { if (String(d).includes('Local:')) resolve(); }); server.once('exit', (c) => reject(Error(`Vite exited ${c}: ${serverErr}`))); }),
    pause(20000).then(() => { throw Error('Vite timeout'); }),
  ]);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));

  let persistedLayout = null;
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (!['fetch', 'xhr'].includes(req.resourceType())) return route.continue();
    const url = new URL(req.url());
    const p = url.pathname;
    calls.requests.push(req.method() + ' ' + url.pathname + url.search);
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      calls.puts.push({ path: p, body });
      if (p.endsWith('/financial-reports/setup/PROFIT_LOSS') && body.profit_loss_layout) persistedLayout = body.profit_loss_layout;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ message: 'saved' }) });
    }
    if (req.method() !== 'GET') return route.fulfill({ status: 405, body: 'No writes in QA' });
    let body;
    if (p.endsWith('/journal-entries/scope')) body = { units: [{ id: 1, name: 'Hotel' }], locations: [{ id: 8, name: 'Hotel Pekanbaru', business_unit_id: 1 }], location_locked: false, default_business_unit_id: null, default_location_id: null };
    else if (p.endsWith('/journal-entries')) { calls.journalPages.push(Number(url.searchParams.get('page') || 1)); body = { ...paginate(journalRows, url), summary: { total_debit: 125000, total_credit: 125000 }, reference_types: ['MANUAL'] }; }
    else if (p.endsWith('/general-ledger/print')) body = { accounts: [{ account_id: 40, account_code: '100-300-100', account_name: 'Inventory Food', opening_balance: '0.00', closing_balance: '6250000.00', total_debit: '6250000.00', total_credit: '0.00', rows: ledgerRows.map((r) => ({ id: r.id, posting_date: r.posting_date, journal_number: r.journal_number, document_number: r.reference_number, document_type: 'GOODS_RECEIPT', description: r.description, location_name: r.location_name, department_name: r.department_name, debit: r.debit, credit: r.credit, balance: r.balance })) }], control: { total_debit: '6250000.00', total_credit: '0.00' } };
    else if (p.endsWith('/general-ledger/account-balances')) body = { items: [{ account_id: 40, account_code: '100-300-100', account_name: 'Inventory Food', normal_balance: 'DEBIT', opening_balance: '0.00', total_debit: '6250000.00', total_credit: '0.00', closing_balance: '6250000.00' }], balance_scope: 'filtered' };
    else if (p.endsWith('/general-ledger')) body = paginate(ledgerRows, url, { summary: { total_debit: 6250000, total_credit: 0 }, totals: { debit: 6250000, credit: 0 } });
    else if (p.endsWith('/trial-balance')) body = paginate(accounts.map((a, i) => ({ ...a, account_id: a.id, account_code: a.code, account_name: a.name, account_type: a.type, account_number: a.code, opening_balance: '1000000.00', period_debit: '250000.00', period_credit: '0.00', closing_balance: '1250000.00', status: i === 0 ? 'ABNORMAL' : 'NORMAL', is_active: true })), url, { summary: { total_debit: 1250000, total_credit: 1250000 } });
    else if (p.endsWith('/financial-reports/setup')) body = persistedLayout ? { ...setup, profit_loss_layout: persistedLayout } : setup;
    else if (p.endsWith('/financial-reports/comparison/export')) return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('fake-xlsx') });
    else if (p.endsWith('/financial-reports/comparison')) body = persistedLayout ? reportWithLayout(persistedLayout) : report();
    else if (p.endsWith('/accounting/category-accounts')) body = categoryTree;
    else if (p.endsWith('/inventory/period-report')) { if (Number(url.searchParams.get('page_size')) === 100) calls.inventoryPages.push(Number(url.searchParams.get('page') || 1)); body = { ...paginate(periodItems, url), summary: { opening_value: '60000000.00', in_value: '15000000.00', out_value: '7500000.00', closing_value: '67500000.00' } }; }
    else if (p.endsWith('/inventory/accounts')) body = [{ id: 40, account_number: '100-300-100', account_name: 'Inventory Food' }];
    else if (p.endsWith('/inventory')) body = { ...paginate(inventoryRows, url), summary: { stock_lines: 50, stock_value: 125000000, low_stock: 0 }, totals_by_account: [] };
    else if (p.endsWith('/goods-receipts/receivable-purchase-orders')) body = [];
    else if (p.endsWith('/goods-receipts')) body = { ...paginate(receipts, url), summary: { waiting_approval: 1, approved_to_post: 2, posted: 9 } };
    else if (p.endsWith('/business-units')) body = units;
    else if (p.endsWith('/locations')) body = locations;
    else if (p.endsWith('/departments')) body = [{ id: 7, code: 'FIN', name: 'Finance', is_active: true, business_unit_id: 1 }];
    else if (p.endsWith('/warehouses')) body = [{ id: 1, code: 'WH-001', name: 'Main warehouse', is_active: true, location_id: 8 }];
    else if (p.endsWith('/suppliers/lookup')) body = [{ id: 1, code: 'SUP-1', name: 'Supplier A' }];
    else if (p.endsWith('/chart-of-accounts/lookup')) body = lookup;
    else if (p.endsWith('/chart-of-accounts/tree')) body = [];
    else if (p.endsWith('/chart-of-accounts')) body = paginate(lookup, url);
    else if (p.endsWith('/products/classification-master')) body = [];
    else if (p.endsWith('/budgets')) body = { items: [] };
    else return route.fulfill({ status: 404, body: JSON.stringify({ detail: `Unmocked ${p}` }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });

  // 1. Unified Reports workspace, grouped searchable picker and navigation entry.
  await page.goto(`http://127.0.0.1:${port}/${suffix}.html`);
  await page.locator('.reports-hub').waitFor();
  await page.getByRole('heading', { name: 'Financial', exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Inventory', exact: true }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: 'Purchasing', exact: true }).count(), 1);
  assert.ok(await page.getByRole('link', { name: /Profit & Loss/, exact: false }).count() > 0);
  assert.equal(await page.getByRole('link', { name: /Financial Statements/, exact: false }).count(), 1, 'annual financial statements appear in the Reports hub');
  await page.getByRole('searchbox', { name: 'Search reports' }).fill('purchase price');
  await page.waitForTimeout(100);
  assert.equal(await page.getByRole('link', { name: /Purchase Price History/, exact: false }).count(), 1);
  assert.equal(await page.getByRole('link', { name: /Profit & Loss/, exact: false }).count(), 0);
  await page.getByRole('searchbox', { name: 'Search reports' }).fill('');
  await page.getByRole('link', { name: /Profit & Loss/, exact: false }).click();
  await page.locator('.workspace-profit-table').waitFor();
  assert.equal(new URL(page.url()).search, '');
  const pickerTrigger = page.getByRole('button', { name: 'Choose report', exact: true });
  assert.match(await pickerTrigger.innerText(), /Reports\s+Profit & Loss/, 'current report is shown in the picker trigger');
  await pickerTrigger.click();
  const pickerPopover = page.locator('.report-picker-popover');
  assert.equal(await pickerPopover.getByRole('group', { name: 'Financial reports' }).count(), 1);
  assert.equal(await pickerPopover.getByRole('group', { name: 'Inventory reports' }).count(), 1);
  assert.equal(await pickerPopover.getByRole('group', { name: 'Purchasing reports' }).count(), 1);
  await pickerPopover.getByRole('searchbox', { name: 'Search report list' }).fill('purchase price');
  assert.equal(await pickerPopover.getByRole('option').count(), 1, 'searchable picker narrows options');
  assert.match(await pickerPopover.getByRole('option').innerText(), /Purchase Price History/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.report-picker-popover').count(), 0);
  assert.ok(await page.getByRole('button', { name: 'Export Excel', exact: true }).count() >= 1, 'visible Export Excel on Profit & Loss');
  await page.locator('.pl-statement-sheet').waitFor();
  for (const [width, height] of [[1440, 1000], [1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    const overflow = await page.evaluate(() => {
      const table = document.querySelector('.workspace-profit-table');
      return {
        document: document.documentElement.scrollWidth - window.innerWidth,
        table: table ? table.scrollWidth - table.clientWidth : 0,
      };
    });
    assert.ok(overflow.document <= 1, `P&L document has no horizontal overflow at ${width}px: ${overflow.document}`);
    if (width >= 768) assert.ok(overflow.table <= 1, `P&L table has no horizontal overflow at ${width}px: ${overflow.table}`);
  }
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 1123, height: 794 });
  await page.waitForTimeout(100);
  const printOverflow = await page.evaluate(() => {
    const table = document.querySelector('.workspace-profit-table');
    return table ? table.scrollWidth - table.clientWidth : 0;
  });
  assert.ok(printOverflow <= 1, `P&L print table fits A4 landscape: ${printOverflow}`);
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(100);
  await page.getByLabel('Report period end', { exact: true }).waitFor();
  await page.getByLabel('Compare against', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Report options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Report filters', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.pl-options-menu').count(), 0, 'Escape closes the report options menu');
  await page.getByRole('button', { name: 'Fullscreen table view', exact: true }).waitFor();

  // Comfortable statement rows on P&L (not the 18px spreadsheet density).
  const profitRowHeight = await page.locator('.workspace-profit-table tbody tr').nth(1).locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.ok(Math.round(profitRowHeight) >= 30, `Profit & Loss statement row should be comfortable (>= 30px), got ${profitRowHeight}`);

  // 2. Contextual COA mapping: drilldown prefill, classification save, posting save.
  await page.getByRole('button', { name: 'Show accounts for Operational Expense', exact: true }).click();
  const drill = page.getByRole('dialog');
  await drill.waitFor();
  await drill.getByRole('button', { name: 'COA Mapping for Operational Expense', exact: true }).click();
  const mapping = page.getByRole('dialog', { name: 'COA Mapping' });
  await mapping.waitFor();
  await mapping.getByLabel('Account').waitFor();
  assert.match(await mapping.getByText(/Selected from report: 500-100/).innerText(), /Selected from report: 500-100/);
  assert.match(await mapping.locator('.coa-summary-card').innerText(), /Operational expense/);
  assert.match(await mapping.locator('.coa-panel-block p').first().innerText(), /report placement only/i);
  await mapping.getByLabel('New category').selectOption('GOI');
  assert.match(await mapping.locator('.coa-impact').innerText(), /move from .*Operational expense.* to .*Gross operating income/i);
  await mapping.getByRole('button', { name: 'Save mapping', exact: true }).click();
  await mapping.waitFor({ state: 'detached' });
  assert.equal(calls.puts.length, 1);
  assert.ok(calls.puts[0].path.endsWith('/financial-reports/setup/PROFIT_LOSS'));
  assert.equal(calls.puts[0].body.profit_loss_categories['10'], 'GOI');
  assert.equal(calls.puts[0].body.profit_loss_categories['20'] === undefined, true);

  // Posting-account mapping tab with category prefill and scope messaging.
  await page.getByRole('button', { name: 'Report options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'COA Mapping', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'COA Mapping' });
  await panel.getByRole('tab', { name: 'Posting accounts', exact: true }).click();
  await panel.getByLabel('Item category').waitFor();
  await panel.getByLabel('Item category').selectOption('FOOD:VEG');
  assert.match(await panel.locator('.coa-summary-card').innerText(), /Direct Purchase Expense/);
  assert.match(await panel.locator('.coa-panel-block p').first().innerText(), /Category default for all items/i);
  assert.match(await panel.locator('.coa-panel-block p').first().innerText(), /Existing posted journals are never reinterpreted/i);
  await panel.getByLabel('Inventory treatment').selectOption('DIRECT_USE');
  await panel.getByLabel('Proposed expense account').selectOption('30');
  assert.match(await panel.locator('.coa-impact').innerText(), /New postings use the proposed mapping/i);
  await panel.getByRole('button', { name: 'Save mapping', exact: true }).click();
  await panel.waitFor({ state: 'detached' });
  assert.equal(calls.puts.length, 2);
  assert.ok(calls.puts[1].path.endsWith('/accounting/category-accounts'));
  assert.deepEqual(calls.puts[1].body.rules[0], { group_code: 'FOOD', subgroup_code: 'VEG', inventory_treatment: 'DIRECT_USE', expense_account_id: 30, inventory_account_id: 40, asset_account_id: 50, is_active: true, notes: null });

  // Report layout editor: custom titles and a custom parent group persist as presentation-only config.
  await page.getByRole('button', { name: 'Report options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Report layout', exact: true }).click();
  await page.locator('#report-layout').waitFor();
  await page.getByRole('button', { name: 'Add parent group', exact: true }).click();
  await page.getByLabel('Group title for GROUP_1', { exact: true }).fill('Gaji');
  await page.locator('#report-layout').getByRole('checkbox', { name: 'Operating Payroll', exact: true }).check();
  await page.locator('#report-layout').getByRole('checkbox', { name: 'Overhead Payroll', exact: true }).check();
  await page.getByLabel('Section title for OPERATING_PAYROLL', { exact: true }).fill('Gaji Operasional');
  await page.getByLabel('Section title for NOP', { exact: true }).fill('Laba Bersih');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForTimeout(150);
  assert.equal(calls.puts.length, 3);
  assert.ok(calls.puts[2].path.endsWith('/financial-reports/setup/PROFIT_LOSS'));
  const savedLayout = calls.puts[2].body.profit_loss_layout;
  assert.deepEqual(savedLayout.groups, [{ key: 'GROUP_1', label: 'Gaji', categories: ['OPERATING_PAYROLL', 'OVERHEAD_PAYROLL'] }]);
  assert.equal(savedLayout.labels.OPERATING_PAYROLL, 'Gaji Operasional');
  assert.equal(savedLayout.labels.NOP, 'Laba Bersih');
  assert.ok(savedLayout.order.includes('GROUP:GROUP_1'), 'new parent group participates in display order');
  await page.goto(`http://127.0.0.1:${port}/${suffix}.html`);
  await page.getByRole('link', { name: /Profit & Loss/, exact: false }).click();
  await page.locator('.workspace-profit-table').waitFor();
  await page.locator('.pl-group-row').waitFor();
  assert.equal((await page.locator('.pl-group-row').innerText()).trim(), 'Gaji', 'custom parent group renders on the P&L statement');
  assert.match(await page.locator('.workspace-profit-table').innerText(), /Gaji Operasional/, 'custom section title renders on screen');
  assert.match(await page.locator('.workspace-profit-table').innerText(), /Laba Bersih/, 'custom bottom-line title renders on screen');
  assert.match(await page.locator('.pl-summary').innerText(), /laba bersih/i, 'summary KPI uses the customized section title');

  // Excel export on P&L sends applied filters.
  await page.getByRole('button', { name: 'Hotel', exact: true }).click();
  await page.waitForTimeout(250);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /profit[_-]loss.*\.xlsx$/);
  const profitExportRequest = calls.requests.find((r) => r.includes('/financial-reports/comparison/export'));
  assert.ok(profitExportRequest && /business_unit_id=1/.test(profitExportRequest), 'P&L export sends applied unit filter');
  await page.getByRole('button', { name: 'Fullscreen table view', exact: true }).click();
  assert.equal(await page.locator('.data-workspace.is-fullscreen').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.data-workspace.is-fullscreen').count(), 0);

  // Report picker navigates inside the report workspace.
  await chooseReport(page, 'Inventory Valuation');
  await page.waitForURL(/\/reports\/inventory\?section=valuation/);
  await page.getByRole('button', { name: 'Excel', exact: true }).waitFor();
  await page.locator('.inventory-report-grid').waitFor();
  const inventoryReportRowHeight = await page.locator('.inventory-report-grid tbody tr').nth(1).locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(Math.round(inventoryReportRowHeight), 20, `Inventory report dense row should be 20px, got ${inventoryReportRowHeight}`);

  // Inventory valuation export collects both server pages.
  calls.inventoryPages.length = 0;
  const valuationDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel', exact: true }).click();
  const valuationFile = await valuationDownload;
  assert.match(valuationFile.suggestedFilename(), /inventory-valuation\.xlsx$/);
  const valuationPath = await valuationFile.path();
  const XLSX = (await import('xlsx')).default;
  const valuationBook = XLSX.readFile(valuationPath, { cellNF: true });
  const valuationSheet = valuationBook.Sheets[valuationBook.SheetNames[0]];
  assert.ok(valuationSheet['A2'].v, 'valuation sheet has rows');
  assert.equal(valuationSheet['G2'].t, 'n', 'valuation numbers are numeric cells');
  assert.equal(valuationSheet['G2'].z, '#,##0.00');
  assert.deepEqual(calls.inventoryPages.sort((a, b) => a - b), [1, 2], 'valuation export requests all pages');

  // 3. Journal workspace: compact tabs, filter persistence, 18px rows, multi-page Excel, mobile dropdown.
  await page.goto(`http://127.0.0.1:${port}/${suffix}.html`);
  await page.locator('.reports-hub').waitFor();
  await page.getByRole('link', { name: /Profit & Loss/, exact: false }).click();
  await page.locator('.workspace-profit-table').waitFor();
  await chooseReport(page, 'General Ledger');
  await page.waitForURL(/\/journal\/general-ledger/);
  await page.locator('.workspace-ledger-table').waitFor();
  await page.locator('.gl-v-group, .gl-v-total, .gl-v-spacer').first().waitFor();
  // Filter persistence General Ledger -> Trial Balance -> General Ledger.
  await page.getByLabel('Search general ledger').fill('Receiving');
  await page.getByLabel('From date').fill('2026-12-01');
  await page.waitForTimeout(150);
  await page.locator('.workspace-accounting-tabs').getByRole('link', { name: 'Trial Balance', exact: true }).click();
  await page.locator('.workspace-page-header h1').filter({ hasText: 'Trial Balance' }).waitFor();
  await page.locator('.workspace-accounting-tabs').getByRole('link', { name: 'General Ledger', exact: true }).click();
  await page.locator('.gl-toolbar').waitFor();
  assert.equal(await page.getByLabel('Search general ledger').inputValue(), 'Receiving', 'GL filters restored after module switch');
  assert.equal(await page.getByLabel('From date').inputValue(), '2026-12-01', 'GL date filter restored after module switch');

  await page.locator('.workspace-accounting-tabs').getByRole('link', { name: 'Journal', exact: true }).click();
  await page.locator('.journal-register-workspace').waitFor();
  const journalFirstRow = page.locator('.journal-register-workspace .workspace-data tbody tr').filter({ hasText: 'MAN-202612-0001' }).first();
  await journalFirstRow.waitFor();
  const journalRowHeight = await journalFirstRow.locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(Math.round(journalRowHeight), 18, `Journal dense row should be 18px, got ${journalRowHeight}`);
  await page.getByLabel('Find a journal').fill('DOC-42');
  await page.getByLabel('Journal status').selectOption('POSTED');
  await page.waitForTimeout(300);
  await page.locator('.workspace-accounting-tabs').getByRole('link', { name: 'Trial Balance', exact: true }).click();
  await page.locator('.workspace-page-header h1').filter({ hasText: 'Trial Balance' }).waitFor();
  await page.locator('.workspace-accounting-tabs').getByRole('link', { name: 'Journal', exact: true }).click();
  await page.locator('.journal-register-workspace').waitFor();
  await page.locator('.workspace-data tbody tr').first().waitFor();
  assert.equal(await page.getByLabel('Find a journal').inputValue(), 'DOC-42', 'Journal search restored');
  assert.equal(await page.getByLabel('Journal status').inputValue(), 'POSTED', 'Journal status restored');

  // Multi-page Journal Excel export.
  calls.journalPages.length = 0;
  const journalDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel', exact: true }).click();
  const journalFile = await journalDownload;
  assert.match(journalFile.suggestedFilename(), /journal-register\.xlsx$/);
  assert.deepEqual(calls.journalPages.sort((a, b) => a - b), [1, 2, 3], 'journal export fetches all pages');
  const journalExports = calls.requests.filter((r) => r.includes('/journal-entries?') && r.includes('page_size=100'));
  assert.equal(journalExports.length, 3, 'journal export fetches 3 pages');
  assert.ok(journalExports.every((r) => r.includes('search=DOC-42') && r.includes('status=POSTED')), 'journal export keeps applied filters');
  const journalBook = XLSX.readFile(await journalFile.path(), { cellDates: true, cellNF: true });
  const journalSheet = journalBook.Sheets[journalBook.SheetNames[0]];
  assert.equal(journalSheet['B2'].v instanceof Date, true, 'journal date cell is a real Excel date');
  assert.equal(journalSheet['J2'].t, 'n', 'journal debit is numeric');
  assert.equal(journalSheet['J2'].z, '#,##0.00');
  assert.equal(journalSheet['!ref'].endsWith(String(300 + 2)), true, 'journal workbook contains all rows and total row');

  // Mobile: active module dropdown replaces tabs; Journal filters stay.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.workspace-accounting-tabs').isVisible(), false);
  assert.equal(await page.locator('.workspace-accounting-select select').isVisible(), true);
  await page.locator('.workspace-accounting-select select').selectOption('/journal/general-ledger');
  await page.locator('.gl-toolbar').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no mobile overflow on GL');
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 4. Inventory and Receiving share compact desktop rows and fullscreen support.
  const goto = async (path) => {
    await page.evaluate((nextPath) => {
      window.history.pushState({}, '', nextPath);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  };
  await goto('/inventory');
  await page.locator('.inventory-workspace').waitFor();
  const stockRow = page.locator('.stock-data-table tbody tr').first();
  await stockRow.waitFor();
  const stockRowHeight = await stockRow.locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(Math.round(stockRowHeight), 18, `Inventory dense row should be 18px, got ${stockRowHeight}`);
  await page.getByRole('button', { name: 'Fullscreen table view', exact: true }).click();
  assert.equal(await page.locator('.inventory-workspace.is-fullscreen').count(), 1, 'Inventory fullscreen opens');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.inventory-workspace.is-fullscreen').count(), 0, 'Inventory fullscreen closes with Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  const stockMobileHeight = await stockRow.locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(Math.round(stockMobileHeight), 30, `Inventory mobile row should be 30px, got ${stockMobileHeight}`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(100);

  await goto('/receiving');
  await page.locator('.receiving-workspace').waitFor();
  const receivingRow = page.locator('.receiving-workspace .workspace-data tbody tr').filter({ hasText: 'RR-1000' }).first();
  await receivingRow.waitFor();
  const receivingRowHeight = await receivingRow.locator('td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(Math.round(receivingRowHeight), 18, `Receiving dense row should be 18px, got ${receivingRowHeight}`);
  assert.equal(await page.locator('.receiving-workspace .workspace-data').count(), 1, 'Receiving uses shared workspace data card');

  // 5. Restricted permissions: Reports hub/picker expose only permitted reports and COA Mapping stays hidden.
  const restrictedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const restrictedPage = await restrictedContext.newPage();
  restrictedPage.setDefaultTimeout(12000);
  const restrictedErrors = [];
  restrictedPage.on('pageerror', (error) => restrictedErrors.push(error.message));
  await restrictedPage.route('**/*', async (route) => {
    const req = route.request();
    if (!['fetch', 'xhr'].includes(req.resourceType())) return route.continue();
    const url = new URL(req.url());
    const p = url.pathname;
    if (req.method() !== 'GET') return route.fulfill({ status: 405, body: 'No writes in QA' });
    let body;
    if (p.endsWith('/inventory/period-report')) body = { ...paginate(periodItems, url), summary: { opening_value: '60000000.00', in_value: '15000000.00', out_value: '7500000.00', closing_value: '67500000.00' } };
    else if (p.endsWith('/inventory/accounts')) body = [{ id: 40, account_number: '100-300-100', account_name: 'Inventory Food' }];
    else return route.fulfill({ status: 404, body: JSON.stringify({ detail: `Unmocked ${p}` }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await restrictedPage.goto(`http://127.0.0.1:${port}/${suffix}.html?restricted=1`);
  await restrictedPage.locator('.reports-hub').waitFor();
  assert.equal(await restrictedPage.getByRole('heading', { name: 'Financial', exact: true }).count(), 0, 'Warehouse role cannot see Financial reports');
  assert.equal(await restrictedPage.getByRole('heading', { name: 'Purchasing', exact: true }).count(), 0, 'Warehouse role cannot see Purchasing reports');
  assert.equal(await restrictedPage.getByRole('heading', { name: 'Inventory', exact: true }).count(), 1, 'Warehouse role sees Inventory reports');
  assert.equal(await restrictedPage.getByRole('link', { name: /Profit & Loss/, exact: false }).count(), 0);
  await restrictedPage.getByRole('link', { name: /Inventory Valuation/, exact: false }).click();
  await restrictedPage.waitForURL(/\/reports\/inventory\?section=valuation/);
  await restrictedPage.locator('.inventory-report-grid').waitFor();
  assert.equal(await restrictedPage.getByRole('button', { name: 'COA Mapping', exact: true }).count(), 0, 'COA Mapping requires finance.manage');
  assert.equal(await restrictedPage.getByRole('button', { name: 'Excel', exact: true }).count(), 1, 'Excel stays visible for permitted reports');
  const restrictedTrigger = restrictedPage.getByRole('button', { name: 'Choose report', exact: true });
  assert.match(await restrictedTrigger.innerText(), /Inventory Valuation/);
  await restrictedTrigger.click();
  const restrictedPopover = restrictedPage.locator('.report-picker-popover');
  assert.equal(await restrictedPopover.getByRole('group', { name: 'Inventory reports' }).count(), 1, 'Inventory group is visible');
  assert.equal(await restrictedPopover.getByRole('group', { name: 'Financial reports' }).count(), 0, 'Financial group hidden');
  assert.equal(await restrictedPopover.getByRole('group', { name: 'Purchasing reports' }).count(), 0, 'Purchasing group hidden');
  const restrictedOptions = await restrictedPopover.getByRole('option').allInnerTexts();
  assert.ok(restrictedOptions.some((text) => text.includes('Inventory Valuation')), 'Inventory report is in picker');
  assert.equal(restrictedOptions.some((text) => text.includes('Profit & Loss')), false, 'Financial report hidden from restricted picker');
  assert.equal(restrictedOptions.some((text) => text.includes('Purchasing Summary')), false, 'Purchasing report hidden from restricted picker');
  assert.equal(restrictedOptions.some((text) => text.includes('Financial Statements')), false, 'Financial statements report hidden from restricted picker');
  await restrictedPage.keyboard.press('Escape');
  assert.deepEqual(restrictedErrors, [], 'restricted workspace renders without page errors');
  await restrictedContext.close();
  console.log('PASS: reports workspace, picker permissions, dense rows, COA mapping prefills/saves/scope, Excel filters/date/number cells, multi-page journal/inventory exports, Journal navigation/filter persistence/mobile tabs, Inventory/Receiving density/fullscreen.');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server?.kill();
  await Promise.all([unlink(`${root}/${suffix}.html`).catch(() => {}), unlink(`${root}/${suffix}.tsx`).catch(() => {})]);
}
