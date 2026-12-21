import { canAccess } from "@/lib/access";

export interface ReportCatalogEntry {
  id: string;
  label: string;
  group: "Financial" | "Inventory" | "Purchasing";
  url: string;
  description: string;
  permission: string;
  roles?: string[];
  keywords?: string[];
}

const INVENTORY_ROLES = ["SYSTEM_ADMINISTRATOR", "WAREHOUSE", "PURCHASING", "FINANCE", "GENERAL_MANAGER", "AUDITOR"];
const PURCHASING_ROLES = ["SYSTEM_ADMINISTRATOR", "PURCHASING", "WAREHOUSE", "FINANCE", "GENERAL_MANAGER", "AUDITOR"];
const FINANCE_ROLES = ["SYSTEM_ADMINISTRATOR", "FINANCE", "GENERAL_MANAGER", "AUDITOR", "VIEWER"];

export const REPORT_CATALOG: ReportCatalogEntry[] = [
  { id: "profit-loss", label: "Profit & Loss", group: "Financial", url: "/profit-loss", description: "Revenue, cost, operating expenses and profit with budget comparison.", permission: "reports.view", roles: FINANCE_ROLES, keywords: ["pnl", "income", "laba rugi"] },
  { id: "balance-sheet", label: "Balance Sheet", group: "Financial", url: "/balance-sheet", description: "Assets, liabilities and equity with movement and balance control.", permission: "reports.view", roles: FINANCE_ROLES, keywords: ["neraca", "equity"] },
  { id: "cash-flow", label: "Cash Flow Statement", group: "Financial", url: "/cash-flow-statement", description: "Direct-method operating, investing and financing cash movement.", permission: "reports.view", roles: FINANCE_ROLES, keywords: ["cash", "bank"] },
  { id: "financial-statements", label: "Financial Statements", group: "Financial", url: "/reports/financial-statements", description: "Annual financial statements: position, comprehensive income, equity and cash flow.", permission: "finance.view", roles: FINANCE_ROLES, keywords: ["financial statements", "annual", "laporan keuangan", "balance sheet", "cash flow", "equity"] },
  { id: "trial-balance", label: "Trial Balance", group: "Financial", url: "/journal/trial-balance", description: "Opening, movement and closing balances by account.", permission: "journal.view", roles: ["SYSTEM_ADMINISTRATOR", "FINANCE", "GENERAL_MANAGER", "AUDITOR"], keywords: ["tb", "gl"] },
  { id: "general-ledger", label: "General Ledger", group: "Financial", url: "/journal/general-ledger", description: "Full posted ledger with account grouping and filters.", permission: "journal.view", roles: ["SYSTEM_ADMINISTRATOR", "FINANCE", "GENERAL_MANAGER", "AUDITOR"], keywords: ["gl", "ledger"] },
  { id: "stock-movement-summary", label: "Stock Movement Summary", group: "Inventory", url: "/inventory/period-report", description: "Expandable inventory COA groups with opening, in, out and closing.", permission: "inventory.view", roles: INVENTORY_ROLES, keywords: ["coa", "period"] },
  { id: "inventory-valuation", label: "Inventory Valuation", group: "Inventory", url: "/reports/inventory?section=valuation", description: "Closing stock value by item and inventory COA account.", permission: "inventory.view", roles: INVENTORY_ROLES, keywords: ["stock", "value"] },
  { id: "inventory-by-warehouse", label: "Valuation by Warehouse", group: "Inventory", url: "/reports/inventory?section=by-warehouse", description: "Opening, in, out and closing stock value per warehouse.", permission: "inventory.view", roles: INVENTORY_ROLES, keywords: ["warehouse"] },
  { id: "inventory-low-stock", label: "Low Stock / Reorder", group: "Inventory", url: "/reports/inventory?section=low-stock", description: "Stock at or below minimum threshold with shortage quantities.", permission: "inventory.view", roles: INVENTORY_ROLES, keywords: ["reorder", "minimum"] },
  { id: "purchasing-summary", label: "Purchasing Summary", group: "Purchasing", url: "/reports/purchasing", description: "Requisitions, purchase orders, receipts and top suppliers.", permission: "reports.purchasing", roles: PURCHASING_ROLES, keywords: ["po", "pr", "receiving"] },
  { id: "price-history", label: "Purchase Price History", group: "Purchasing", url: "/reports/purchasing?view=price-history", description: "Posted receiving lines and unit cost history per item and supplier.", permission: "reports.purchasing", roles: PURCHASING_ROLES, keywords: ["cost", "supplier"] },
];

export function canViewReport(
  user: Parameters<typeof canAccess>[0],
  report: ReportCatalogEntry,
) {
  return canAccess(user, report.roles, report.permission);
}

export function availableReports(user: Parameters<typeof canAccess>[0]) {
  return REPORT_CATALOG.filter((report) => canViewReport(user, report));
}

export const REPORT_GROUPS: ReportCatalogEntry["group"][] = ["Financial", "Inventory", "Purchasing"];

