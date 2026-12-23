/** Browser regression for the non-Stock Inventory module screens with synthetic GET-only fixtures. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile, unlink, mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

const root = process.cwd();
const suffix = `.qa-inventory-module-${process.pid}`;
const port = 5195;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
let browser;

const accounts = [
  { id: 1, account_number: "100-300-100", account_name: "Inventory Food" },
  { id: 2, account_number: "100-110-115", account_name: "Petty Cash" },
];
const lookupAccounts = [
  { id: 1, account_code: "100-300-100", account_name: "Inventory Food", account_type: "ASSET", normal_balance: "DEBIT", is_posting: true, is_active: true, account_subtype: "BANK", cash_flow_category: null, financial_statement_group: null },
  { id: 2, account_code: "500-300-100", account_name: "Inventory Expense", account_type: "EXPENSE", normal_balance: "DEBIT", is_posting: true, is_active: true, account_subtype: "OTHER", cash_flow_category: null, financial_statement_group: null },
];
const units = [{ id: 1, code: "HOTEL", name: "Hotel", is_active: true }];
const locations = [{ id: 1, code: "HOTEL", name: "Hotel Pekanbaru", business_unit_id: 1, is_active: true }];
const departments = [{ id: 7, code: "FB", name: "Food & Beverage", business_unit_id: 1, location_id: 1, is_active: true }];
const warehouses = [{ id: 1, code: "WH-001", name: "Main warehouse", location_id: 1, is_active: true }];
const products = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, product_id: i + 1, product_code: `1-1000${String(i + 1).padStart(2, "0")}`,
  product_name: `BEEF ITEM ${i + 1}`, name: `BEEF ITEM ${i + 1}`, uom: "KG",
  warehouse_id: 1, warehouse_code: "WH-001", warehouse_name: "Main warehouse",
  quantity: 20 + i, minimum_stock: 5, shortage: i === 0 ? 3 : 0, low_stock: i === 0,
  average_cost: 50000, stock_value: (20 + i) * 50000, inventory_account_code: "100-300-100", inventory_account_name: "Inventory Food",
}));

const movementRows = Array.from({ length: 40 }, (_, i) => {
  const p = products[i % products.length];
  const isIn = i % 2 === 0;
  return {
    id: i + 1, movement_number: `MV-${i + 1}`, movement_date: "2026-10-15",
    movement_type: isIn ? "IN" : "OUT", source_kind: isIn ? "PURCHASE" : "USAGE",
    source_label: isIn ? "Purchase / Receiving" : "Operations / Usage",
    in_quantity: isIn ? 5 : 0, out_quantity: isIn ? 0 : 2, running_quantity: 50 - i,
    inventory_account_id: 1, inventory_account_code: "100-300-100", inventory_account_name: "Inventory Food",
    product_id: p.product_id, product_code: p.product_code, product_name: p.product_name,
    warehouse_id: 1, warehouse_name: "Main warehouse", quantity: isIn ? 5 : 2,
    unit_cost: 50000, movement_value: isIn ? 250000 : 100000,
    reference_type: isIn ? "GOODS_RECEIPT" : "STORE_REQUEST", reference_id: i + 1,
    reference_number: isIn ? `GR-${i + 1}` : `SR-${i + 1}`,
    goods_receipt_id: isIn ? 600 + i : null, receipt_number: isIn ? `GR-${i + 1}` : null,
    purchase_order_id: null, purchase_order_number: null,
    notes: i % 3 === 0 ? "Receiving note" : null,
  };
});
const movementSummary = { in_qty: 100, out_qty: 40, net_qty: 60, in_value: 5000000, out_value: 2000000, net_value: 3000000 };
const movementsPayload = (url) => {
  const page = Number(url.searchParams.get("page") || 1);
  const size = Number(url.searchParams.get("page_size") || 50);
  return {
    items: movementRows.slice((page - 1) * size, page * size),
    history_balances: [{ warehouse_id: 1, warehouse_code: "WH-001", warehouse_name: "Main warehouse", current_quantity: 60, opening_quantity: 20, closing_quantity: 60 }],
    history_period: { date_from: "2026-10-01", date_to: "2026-10-15" },
    summary: movementSummary,
    totals_by_account: [{ account_id: 1, account_code: "100-300-100", account_name: "Inventory Food", in_qty: 100, out_qty: 40, net_qty: 60, in_value: 5000000, out_value: 2000000, net_value: 3000000 }],
    page, page_size: size, total_items: movementRows.length, total_pages: Math.ceil(movementRows.length / size), has_next: false, has_previous: false,
  };
};

const returnDoc = (i) => ({
  id: i, number: `RET-${String(i).padStart(4, "0")}`, goods_receipt_id: 11, warehouse_id: 1,
  receipt_number: "GR-0011", supplier_name: "PT Supplier", purpose: "REPLACEMENT", status: "POSTED",
  reason: "Damaged packaging", return_date: "2026-10-15", total_cost: 100000, clearing_balance: 0,
  journal_entry_id: 501, credit_journal_id: null, credit_reference: null, credit_applied: null, supplier_credit: null,
  items: [{ id: 100 + i, product_id: 1, code: "1-100001", name: "BEEF ITEM 1", uom: "KG", quantity: 2, replaced_quantity: 0, line_cost: 50000 }],
  remaining_supplier_credit: 150000, replacement_receipts: [],
  events: [{ id: 1, kind: "APPLY", date: "2026-10-20", amount: 50000, reference: "INV-1", reason: "Use supplier credit", journal_entry_id: 777, reversed: false }],
});
const returnDetails = returnDoc(9);
const returnsPayload = (url) => {
  const page = Number(url.searchParams.get("page") || 1);
  const search = (url.searchParams.get("search") || "").toLowerCase();
  const items = Array.from({ length: 25 }, (_, i) => returnDoc(i + 1));
  const filtered = search ? items.filter((row) => `${row.number} ${row.receipt_number}`.toLowerCase().includes(search)) : items;
  return { items: filtered.slice((page - 1) * 10, page * 10), total_pages: Math.max(1, Math.ceil(filtered.length / 10)) };
};
const returnSource = {
  id: 11, warehouse_id: 1, number: "GR-0011", supplier: "PT Supplier",
  items: [{ id: 100, code: "1-100001", name: "BEEF ITEM 1", uom: "KG", received: 10, returned: 2, remaining: 8, available: 5 }],
  invoices: [{ id: 1, number: "INV-1", status: "POSTED", balance: 100000, total: 200000 }],
};

const periodTotals = {
  opening_value: 1000000, in_value: 250000, out_value: 125000, closing_value: 1125000,
  opening_quantity: 40, receiving_quantity: 10, operational_quantity: 5, return_quantity: 0,
  replacement_quantity: 0, adjustment_quantity: 0, other_quantity: 0, closing_quantity: 45,
};
const periodRow = (i) => ({
  id: i + 1, product_id: products[i % products.length].product_id, product_code: products[i % products.length].product_code,
  product_name: products[i % products.length].product_name, warehouse_id: 1, warehouse: "Main warehouse", uom: "KG",
  inventory_account_id: 1, inventory_account_code: "100-300-100", inventory_account_name: "Inventory Food",
  opening_quantity: 40, opening_value: 1000000, receiving_quantity: 10, receiving_value: 250000,
  operational_quantity: 5, operational_value: 125000, return_quantity: 0, return_value: 0,
  replacement_quantity: 0, replacement_value: 0, adjustment_quantity: 0, adjustment_value: 0,
  other_quantity: 0, other_value: 0, closing_quantity: 45, closing_value: 1125000, missing_inventory_snapshot: false,
});
const periodAccount = {
  account_id: 1, account_code: "100-300-100", account_name: "Inventory Food", stock_lines: 2,
  totals: periodTotals, by_uom: [{ uom: "KG", totals: periodTotals }],
};
const periodSummary = {
  totals: periodTotals, by_uom: [{ uom: "KG", totals: periodTotals }], accounts: [periodAccount],
};
const periodPage = (url) => {
  const view = url.searchParams.get("view");
  if (view === "summary") return { ...periodSummary, total_items: 2 };
  if (view === "account") return { items: [periodRow(0), periodRow(1)], total_items: 2, total_pages: 1, summary: periodTotals };
  return { items: [periodRow(0), periodRow(1)], total_items: 2, total_pages: 1, summary: periodTotals };
};

const adjustmentRows = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1, adjustment_number: `ADJ-${String(i + 1).padStart(4, "0")}`, adjustment_date: "2026-10-15",
  warehouse_id: 1, warehouse_code: "WH-001", warehouse_name: "Main warehouse",
  reason: "Damaged goods", status: i % 3 === 0 ? "POSTED" : i % 3 === 1 ? "DRAFT" : "VOID",
  total_adjustment_value: 25000, created_by_name: "QA Admin",
}));
const adjustmentDetail = {
  ...adjustmentRows[1], total_adjustment_value: 25000, notes: "Count correction", posted_by_name: "QA Admin",
  items: [{ id: 1, product_id: 1, product_code: "1-100001", product_name: "BEEF ITEM 1", uom: "KG", system_quantity: 10, adjusted_quantity: 8, delta_quantity: -2, unit_cost: 50000, line_value: 100000 }],
};
const opnameRows = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1, opname_number: `SO-${String(i + 1).padStart(4, "0")}`, count_date: "2026-10-15",
  warehouse_name: "Main warehouse", location_name: "Hotel Pekanbaru", total_items: 10,
  total_variance_quantity: i, status: i % 2 === 0 ? "DRAFT" : "POSTED", blind_count: false, items: [],
}));
const opnameDetail = {
  id: 7, opname_number: "SO-0007", status: "DRAFT", count_date: "2026-10-15", warehouse_id: 1,
  warehouse_name: "Main warehouse", location_name: "Hotel Pekanbaru", department_name: "Food & Beverage",
  total_items: 2, total_variance_quantity: 1, blind_count: false,
  allowed_actions: { can_edit: true, can_submit: true },
  items: [
    { id: 1, product_id: 1, product_code: "1-100001", product_name: "BEEF ITEM 1", uom: "KG", system_quantity: 10, physical_quantity: null, variance_quantity: null, unit_cost: 50000, variance_value: 0 },
    { id: 2, product_id: 2, product_code: "1-100002", product_name: "BEEF ITEM 2", uom: "KG", system_quantity: 20, physical_quantity: null, variance_quantity: null, unit_cost: 50000, variance_value: 0 },
  ],
};
const storeRequestRows = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1, sr_number: `SR-${String(i + 1).padStart(4, "0")}`, status: i % 2 === 0 ? "APPROVED" : "DRAFT",
  request_date: "2026-10-15", last_issue_date: null, requester_name: "QA Admin",
  warehouse_name: "Main warehouse", department_name: "Food & Beverage", total_remaining_quantity: 8,
}));
const storeRequestDetail = {
  id: 5, sr_number: "SR-0005", status: "APPROVED", request_date: "2026-10-15", last_issue_date: null,
  requester_name: "QA Admin", business_unit_id: 1, business_unit_name: "Hotel", department_id: 7,
  department_name: "Food & Beverage", location_id: 1, location_name: "Hotel Pekanbaru",
  warehouse_id: 1, warehouse_code: "WH-001", warehouse_name: "Main warehouse", notes: "Monthly stock",
  estimated_total: 500000, total_requested_quantity: 10, total_issued_quantity: 2, total_remaining_quantity: 8,
  allowed_actions: { can_edit: false, can_submit: false, can_approve: false, can_reject: false, can_issue: true, can_print: true },
  items: [{ id: 31, product_id: 1, product_code: "1-100001", product_name: "BEEF ITEM 1", uom: "KG", requested_quantity: 10, issued_quantity: 2, remaining_quantity: 8, available_stock: 5, reference_unit_cost: 50000, estimated_value: 500000 }],
  issues: [],
  approval_history: [{ level: 1, name: "Store Approval", approver_role: "WAREHOUSE", location_name: "Hotel Pekanbaru", status: "APPROVED", approver_name: "QA Approver", decided_at: "2026-10-15T10:00:00Z", comment: "OK" }],
};

const views = {
  movements: { path: "/inventory/movements", ready: "text=Recent item events" },
  returns: { path: "/inventory/returns", ready: "table" },
  returnDetail: { path: "/inventory/returns?id=9", ready: "text=RET-0009" },
  period: { path: "/inventory/period-report", ready: "text=Stock Movement Summary" },
  reports: { path: "/reports/inventory", ready: "text=Items by inventory COA" },
  reportsWarehouse: { path: "/reports/inventory?section=by-warehouse", ready: "text=Valuation by Warehouse" },
  reportsLowStock: { path: "/reports/inventory?section=low-stock", ready: "text=Low Stock / Reorder" },
  adjustments: { path: "/stock-adjustments", ready: "text=ADJ-0001" },
  opnames: { path: "/stock-opnames", ready: "text=SO-0001" },
  opnameDetail: { path: "/stock-opnames/7", ready: "text=SO-0007" },
  storeRequests: { path: "/store-requests", ready: "text=SR-0001" },
  storeRequestDetail: { path: "/store-requests/5", ready: "text=SR-0005" },
  putAway: { path: "/put-away", ready: "text=Put Away is not available" },
};

const html = `${root}/${suffix}.html`;
const entry = `${root}/${suffix}.tsx`;
try {
  await writeFile(html, `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${suffix}.tsx"></script></body></html>`);
  await writeFile(entry, `import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,Routes,Route}from'react-router-dom';import{QueryClientProvider,QueryClient}from'@tanstack/react-query';import AppLayout from'./src/layouts/AppLayout';import InventoryMovementPage from'./src/modules/warehouse/inventory/pages/InventoryMovementPage';import InventoryReturnsPage from'./src/modules/warehouse/inventory-returns/InventoryReturnsPage';import InventoryPeriodReportPage from'./src/modules/warehouse/inventory/pages/InventoryPeriodReportPage';import InventoryReportsPage from'./src/modules/warehouse/inventory/pages/InventoryReportsPage';import StockAdjustmentPage from'./src/modules/warehouse/inventory-adjustment/pages/StockAdjustmentPage';import StockOpnamePage from'./src/modules/warehouse/stock-opname/StockOpnamePage';import StockOpnameDetailPage from'./src/modules/warehouse/stock-opname/StockOpnameDetailPage';import StoreRequestPage from'./src/modules/warehouse/store-request/StoreRequestPage';import StoreRequestDetailPage from'./src/modules/warehouse/store-request/StoreRequestDetailPage';import PutAwayPage from'./src/modules/warehouse/put-away/pages/PutAwayPage';import useAuth from'./src/store/auth';import './src/styles/index.css';useAuth.setState({user:{id:1,full_name:'QA Administrator',username:'qa-inventory',roles:[{name:'SYSTEM_ADMINISTRATOR'}]},loading:false,authenticated:true});const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});const path=new URLSearchParams(window.location.search).get('path')||'/inventory/movements';createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes><Route element={<AppLayout/>}><Route path="inventory/movements" element={<InventoryMovementPage/>}/><Route path="inventory/returns" element={<InventoryReturnsPage/>}/><Route path="inventory/period-report" element={<InventoryPeriodReportPage/>}/><Route path="reports/inventory" element={<InventoryReportsPage/>}/><Route path="stock-adjustments" element={<StockAdjustmentPage/>}/><Route path="stock-opnames" element={<StockOpnamePage/>}/><Route path="stock-opnames/:id" element={<StockOpnameDetailPage/>}/><Route path="store-requests" element={<StoreRequestPage/>}/><Route path="store-requests/:id" element={<StoreRequestDetailPage/>}/><Route path="put-away" element={<PutAwayPage/>}/></Route></Routes></MemoryRouter></QueryClientProvider>);`);
  server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, stdio: "pipe" });
  await Promise.race([new Promise((resolve, reject) => { server.stdout.on("data", (d) => { if (String(d).includes("Local:")) resolve(); }); server.once("exit", (code) => reject(new Error(`Vite exited ${code}`))); }), pause(20000).then(() => { throw new Error("Vite startup timed out"); })]);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  const requests = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const request = route.request();
    if (!["xhr", "fetch"].includes(request.resourceType())) return route.continue();
    const url = new URL(request.url());
    const p = url.pathname;
    requests.push(url);
    assert.equal(request.method(), "GET", "Density test must not mutate data");
    let body;
    if (p.endsWith("/inventory/movements")) body = movementsPayload(url);
    else if (p.endsWith("/inventory/returns/sources")) body = { items: [{ id: 11, number: "GR-0011", supplier: "PT Supplier" }], total_pages: 1 };
    else if (/\/inventory\/returns\/sources\/\d+$/.test(p)) body = returnSource;
    else if (/\/inventory\/returns\/\d+\/credit-invoices$/.test(p)) body = { items: [{ id: 1, number: "INV-1", balance: 100000 }], total_pages: 1 };
    else if (/\/inventory\/returns\/\d+$/.test(p)) body = returnDetails;
    else if (p.endsWith("/inventory/returns")) body = returnsPayload(url);
    else if (p.endsWith("/inventory/period-report")) body = periodPage(url);
    else if (p.endsWith("/inventory/accounts")) body = accounts;
    else if (p.endsWith("/inventory")) {
      const low = url.searchParams.get("health") === "LOW_STOCK";
      const pageNo = Number(url.searchParams.get("page") || 1), size = Number(url.searchParams.get("page_size") || 50);
      const items = low ? [{ ...products[0] }] : products;
      body = {
        items: items.slice((pageNo - 1) * size, pageNo * size),
        total_items: low ? 1 : items.length, total_pages: 1, page: pageNo, page_size: size, has_next: false, has_previous: false,
        summary: { stock_lines: 12, stock_value: 15000000, monitored_lines: 12, low_stock: 1 },
        totals_by_account: [{ ...accounts[0], stock_value: 15000000, quantity: 120 }],
      };
    } else if (p.endsWith("/stock-adjustments")) body = { items: adjustmentRows, page: 1, page_size: 25, total_items: 30, total_pages: 2, summary: { status_counts: { DRAFT: 10, POSTED: 10, VOID: 10 } } };
    else if (/\/stock-adjustments\/\d+$/.test(p)) body = adjustmentDetail;
    else if (p.endsWith("/stock-opnames")) body = { items: opnameRows, page: 1, page_size: 50, total_items: 30, total_pages: 1, blind_count: false, has_next: false, has_previous: false };
    else if (/\/stock-opnames\/\d+$/.test(p)) body = opnameDetail;
    else if (p.endsWith("/store-requests")) body = { items: storeRequestRows, page: 1, page_size: 50, total_items: 30, total_pages: 1, has_next: false, has_previous: false };
    else if (/\/store-requests\/\d+$/.test(p)) body = storeRequestDetail;
    else if (p.endsWith("/chart-of-accounts/lookup")) body = lookupAccounts;
    else if (p.endsWith("/business-units")) body = units;
    else if (p.endsWith("/locations")) body = locations;
    else if (p.endsWith("/departments")) body = departments;
    else if (p.endsWith("/warehouses")) body = warehouses;
    else return route.fulfill({ status: 404, body: `Unmocked API request blocked: ${p}` });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });

  const goto = async (view) => {
    const definition = views[view];
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`http://127.0.0.1:${port}/${suffix}.html?path=${encodeURIComponent(definition.path)}`);
    await page.locator(".data-workspace.inventory-module-workspace").waitFor();
    if (definition.ready.startsWith("text=")) await page.getByText(definition.ready.slice(5), { exact: false }).first().waitFor();
    else await page.locator(definition.ready).first().waitFor();
    await pause(250);
  };

  const measure = () => page.evaluate(() => {
    const q = (selector) => document.querySelector(selector);
    const box = (selector) => q(selector)?.getBoundingClientRect();
    const style = (selector, property) => q(selector) ? getComputedStyle(q(selector))[property] : null;
    return {
      workspaceRadius: style(".data-workspace.inventory-module-workspace", "borderRadius"),
      header: box(".workspace-page-header")?.height,
      summary: box(".workspace-summary, [aria-label=\"Page summary\"]")?.height,
      filter: box(".inventory-filter-card, .workspace-filter-panel")?.height,
      toolbar: box(".inventory-report-toolbar")?.height,
      dataRadius: style(".workspace-data", "borderRadius") ?? style(".data-workspace.inventory-module-workspace .rounded-xl", "borderRadius"),
      dataCardRadius: style(".data-workspace.inventory-module-workspace .rounded-xl", "borderRadius"),
      th: box(".workspace-data table thead th:not([colspan])")?.height ?? box("table thead th:not([colspan])")?.height,
      td: box(".workspace-data table tbody tr td:not([colspan])")?.height ?? box("table tbody td:not([colspan])")?.height,
      font: style(".workspace-data table tbody td, table tbody td", "fontSize"),
      overflow: document.documentElement.scrollWidth > innerWidth,
      workspaceOverflow: style(".data-workspace.inventory-module-workspace", "overflow"),
    };
  });

  const assertDensity = async (view, { summary = true, table = true, allowTallHeader = false, allowTallPageHeader = false } = {}) => {
    const metric = await measure();
    assert.equal(metric.overflow, false, `${view}: desktop must not overflow the page`);
    assert.ok(metric.header >= 27 && metric.header <= (allowTallPageHeader ? 50 : 34), `${view}: compact header (~29px${allowTallPageHeader ? " / compact two-line detail" : ""}), got ${metric.header}`);
    if (summary) assert.ok(metric.summary >= 28 && metric.summary <= 34, `${view}: summary strip (~30px), got ${metric.summary}`);
    if (table) {
      assert.equal(metric.dataRadius, "5px", `${view}: data worksheet radius is 5px`);
      assert.ok(metric.th >= 20 && metric.th <= (allowTallHeader ? 36 : 24), `${view}: table header ${allowTallHeader ? "two-line " : ""}~22px, got ${metric.th}`);
      assert.ok(metric.td >= 18 && metric.td <= 22, `${view}: dense row ~20px, got ${metric.td}`);
      assert.equal(metric.font, "10px", `${view}: dense table text is 10px, got ${metric.font}`);
    }
    return metric;
  };

  const shot = async (name) => {
    if (!process.env.QA_SCREENSHOT_DIR) return;
    await mkdir(process.env.QA_SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.QA_SCREENSHOT_DIR}/inventory-module-${name}.png` });
  };

  for (const view of Object.keys(views)) {
    await goto(view);
    if (view === "period") {
      await page.locator("table tbody tr button").first().click();
      await page.getByText("1-100001").first().waitFor();
    }
    const metric = await assertDensity(view, { summary: !["reportsWarehouse", "putAway"].includes(view), table: !["putAway"].includes(view), allowTallHeader: view === "reportsWarehouse", allowTallPageHeader: view === "storeRequestDetail" });
    if (view === "movements") {
      assert.ok(metric.filter <= 40, `Movement filter panel stays compact, got ${metric.filter}`);
      await page.getByRole("button", { name: "View history for 1-100001" }).first().click();
      await page.getByText("Matching events").first().waitFor();
      const focused = await measure();
      assert.ok(focused.summary >= 28 && focused.summary <= 34, `Focused movement summary stays ~30px, got ${focused.summary}`);
    }
    if (view === "returns") {
      await page.getByRole("button", { name: /RET-0001/ }).click();
      await page.getByText("RET-0001").first().waitFor();
      await page.getByText("Use / refund supplier credit").waitFor();
      assert.ok((await page.locator("details").first().boundingBox()).height < 40, "Return credit details stay compact");
      assert.ok(await page.locator("table tbody tr").count() > 1);
    }
    if (view === "returnDetail") {
      await page.getByText("Use / refund supplier credit").waitFor();
      assert.ok(await page.locator("table").filter({ has: page.locator("th", { hasText: "Reference / reason" }) }).locator("tbody tr").count() >= 1, "ReturnCompletion history table renders");
      await page.getByText("Use / refund supplier credit").click();
      assert.equal(await page.locator("details").first().getAttribute("open"), "");
    }
    if (view === "reports") {
      assert.ok((await page.locator(".inventory-report-grid tbody tr").count()) >= 3);
      await page.getByRole("button", { name: /Report/ }).count();
    }
    if (view === "reportsWarehouse") {
      assert.ok(await page.locator(".inventory-report-grid tbody tr").count() >= 1);
    }
    if (view === "reportsLowStock") {
      assert.ok(await page.locator(".inventory-report-grid tbody tr").count() >= 1);
    }
    if (view === "adjustments") {
      await page.locator(".workspace-data tbody tr").first().locator("button").first().click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const dialogMetric = await dialog.evaluate((el) => ({
        className: el.className,
        radius: getComputedStyle(el).borderRadius,
        headerBg: getComputedStyle(el.children[0]).backgroundColor,
        th: el.querySelector("table thead th")?.getBoundingClientRect().height,
        td: el.querySelector("table tbody td")?.getBoundingClientRect().height,
      }));
      assert.match(dialogMetric.className, /inventory-ui-dialog/);
      assert.equal(dialogMetric.radius, "6px");
      assert.equal(Number.parseInt(dialogMetric.th), 22);
      assert.equal(Number.parseInt(dialogMetric.td), 20);
      await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).first().click();
      await page.getByRole("button", { name: "New Adjustment" }).click();
      await page.getByRole("dialog").waitFor();
      const formMetric = await page.getByRole("dialog").evaluate((el) => ({
        radius: getComputedStyle(el).borderRadius,
        input: el.querySelector("input:not([type=checkbox])")?.getBoundingClientRect().height,
        title: el.querySelector("h2")?.getBoundingClientRect().height,
      }));
      assert.equal(formMetric.radius, "6px");
      assert.ok(formMetric.input >= 24 && formMetric.input <= 26, `Adjustment input compact, got ${formMetric.input}`);
      assert.ok(formMetric.title <= 18, `Adjustment dialog title compact, got ${formMetric.title}`);
      await shot("adjustment-dialog");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    if (view === "opnames") {
      assert.equal(await page.getByRole("columnheader", { name: "Variance", exact: true }).count(), 1);
      await page.getByRole("button", { name: "Create Stock Opname" }).click();
      const modal = page.locator(".fixed.inset-0 .rounded-xl");
      await modal.waitFor();
      const modalMetric = await modal.evaluate((el) => ({
        padding: getComputedStyle(el).padding,
        input: el.querySelector("button[role=combobox], input")?.getBoundingClientRect().height,
        radius: getComputedStyle(el).borderRadius,
      }));
      assert.equal(modalMetric.radius, "6px");
      assert.ok(parseFloat(modalMetric.padding) <= 10, `Opname modal stays compact, got ${modalMetric.padding}`);
      await shot("opname-modal");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    if (view === "opnameDetail") {
      assert.ok((await page.locator("table tbody tr").count()) >= 2);
      const input = await page.locator("table tbody input").first().evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(input <= 26, `Opname count input compact, got ${input}`);
    }
    if (view === "storeRequests") {
      await page.getByRole("button", { name: "Create Store Request" }).click();
      const modal = page.locator(".fixed.inset-0 .rounded-xl");
      await modal.waitFor();
      const modalMetric = await modal.evaluate((el) => ({
        padding: getComputedStyle(el).padding,
        radius: getComputedStyle(el).borderRadius,
        title: el.querySelector("h2")?.getBoundingClientRect().height,
      }));
      assert.equal(modalMetric.radius, "6px");
      assert.ok(parseFloat(modalMetric.padding) <= 10, `Store request modal stays compact, got ${modalMetric.padding}`);
      assert.ok(modalMetric.title <= 18, `Store request modal title compact, got ${modalMetric.title}`);
      await shot("store-request-modal");
      await page.getByRole("button", { name: "Close", exact: true }).click();
    }
    if (view === "storeRequestDetail") {
      assert.ok(await page.getByText("Store Approval").count());
      await page.getByRole("button", { name: "Create Issue" }).click();
      const modal = page.locator(".fixed.inset-0 .rounded-xl");
      await modal.waitFor();
      const modalMetric = await modal.evaluate((el) => ({
        radius: getComputedStyle(el).borderRadius,
        th: el.querySelector("table thead th")?.getBoundingClientRect().height,
        td: el.querySelector("table tbody td")?.getBoundingClientRect().height,
      }));
      assert.equal(modalMetric.radius, "6px");
      assert.ok(modalMetric.th <= 24, `Issue modal header compact, got ${modalMetric.th}`);
      assert.ok(modalMetric.td <= 30, `Issue modal row compact, got ${modalMetric.td}`);
      await page.getByRole("button", { name: "Close", exact: true }).click();
    }
    if (view === "putAway") {
      const empty = page.locator(".data-workspace.inventory-module-workspace .border-dashed");
      assert.ok((await empty.boundingBox()).height <= 120, "Put Away empty state stays compact");
    }
    if (view === "adjustments" && process.env.QA_SCREENSHOT_DIR) await shot("adjustments");
    if (view === "movements" && process.env.QA_SCREENSHOT_DIR) await shot("movements");
    if (view === "reports" && process.env.QA_SCREENSHOT_DIR) await shot("reports");

    // Mobile regression: our desktop rules must not apply, and the page must stay overflow-free.
    await page.setViewportSize({ width: 390, height: 844 });
    await pause(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${view}: mobile must not overflow`);
    if (view === "returns" && process.env.QA_SCREENSHOT_DIR) await shot("returns-mobile");

    // Print must remain unclipped.
    await page.emulateMedia({ media: "print" });
    assert.notEqual(await page.locator(".data-workspace.inventory-module-workspace").evaluate((el) => getComputedStyle(el).overflow), "auto", `${view}: print must not be clipped by the screen worksheet`);
    await page.emulateMedia({ media: "screen" });
    console.log(`PASS ${view}: compact desktop header/summary/tables, mobile and print, zero writes`);
  }

  assert.deepEqual(errors, []);
  assert.ok(requests.every((url) => url.searchParams.get("path") !== "/write"), "only GET fixtures used");
  console.log("PASS: Inventory module (non-Stock) desktop density, dialogs, mobile and print with zero writes.");
} finally {
  await browser?.close();
  server?.kill();
  await Promise.all([unlink(html).catch(() => {}), unlink(entry).catch(() => {})]);
}
