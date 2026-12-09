import type { NavigationGroup } from "@/components/navigation/navigationConfig";

const menuRoutes: Record<string, readonly string[]> = {
  "Memilih unit dan organisasi": ["/organization-dimensions?section=business-units", "/organization-dimensions?section=locations", "/organization-dimensions?section=departments"],
  "Draft, submit, approve, dan post": ["/approval-center"],
  "Point of Sales (POS) dan Hotel F&B": ["/pos", "/pos/operations", "/pos/sales"],
  "Administration dan POS Settings": ["/settings/pos", "/users", "/roles", "/settings"],
  "Item Master": ["/hotel-items", "/products", "/hotel-sell-items", "/sell-items"],
  "Rantai dokumen": ["/purchase-requisitions", "/purchase-orders", "/receiving", "/accounts-payable"],
  "PR, ML, dan PO": ["/purchase-requisitions", "/market-lists", "/purchase-orders"],
  "Create Purchase Requisition (PR)": ["/purchase-requisitions"],
  "Receiving normal": ["/receiving"],
  "Historical Entry": ["/receiving"],
  "Foto Receiving historis": ["/receiving"],
  "Tax dan invoice supplier": ["/accounts-payable", "/receiving"],
  "Stock dan Stock Movement": ["/inventory", "/inventory/movements"],
  "Store Request dan pengeluaran gudang": ["/store-requests"],
  "Stock Opname": ["/stock-opnames"],
  "Supplier Returns": ["/inventory/returns", "/inventory/movements"],
  "Stock Adjustment": ["/stock-adjustments"],
  "Suppliers, Warehouses, dan Item Master": ["/suppliers", "/warehouses", "/hotel-items", "/products"],
  "Saldo awal, transaksi, dan GL": ["/finance-setup", "/journal/general-ledger"],
  "Accounting period dan tanggal": ["/finance-setup/accounting-periods"],
  "AP: receiving sampai pembayaran": ["/accounts-payable", "/receiving"],
  "AP Suspense": ["/accounts-payable", "/journal/general-ledger"],
  "Supplier invoice dan pajak": ["/accounts-payable"],
  Payment: ["/accounts-payable", "/journal"],
  "AP workspace": ["/accounts-payable"],
  "Journal Entry manual": ["/journal"],
  "Bulk import journal": ["/journal"],
  Reconciliation: ["/financial-reconciliation"],
  "AR, cashier, dan petty cash": ["/accounts-receivable", "/cash-bank/petty-cash"],
  "Fixed assets dan amortization": ["/fixed-assets"],
  "Category dan aktivasi": ["/fixed-assets"],
  "Depresiasi, amortisasi, transfer, disposal": ["/fixed-assets"],
  "Closing otomatis": ["/finance-setup/accounting-periods"],
  "Cash & Bank dan Petty Cash": ["/cash-bank", "/cash-bank/petty-cash"],
  Fiscal: ["/finance/fiscal/coa", "/finance/fiscal/reconciliation", "/finance/fiscal/lampiran-1d", "/finance/fiscal/spt-1771"],
  "Profit & Loss": ["/profit-loss"],
  "Balance Sheet / Neraca": ["/balance-sheet"],
  "Perbandingan periode": ["/profit-loss", "/balance-sheet"],
  "Trial Balance dan General Ledger": ["/journal/general-ledger", "/journal/trial-balance"],
  "Budget Input": ["/budgets"],
  Statistics: ["/statistics"],
  "Dashboard dan Executive View": ["/dashboard", "/executive-view"],
  "Inventory Reports dan Stock Movement Summary": ["/reports/inventory", "/inventory/period-report"],
  "Purchasing Reports": ["/reports/purchasing"],
};

const journalTabs = [
  { title: "General Ledger", url: "/journal/general-ledger" },
  { title: "Trial Balance", url: "/journal/trial-balance" },
];

export function visibleManualLinks(navigation: NavigationGroup[]) {
  const menu = navigation.flatMap((group) => group.url ? [group] : (group.children ?? []).filter((item) => !item.disabled));
  const links = new Map<string, string>();
  for (const item of menu) {
    if (item.url) links.set(item.url, item.title);
  }
  if (links.has("/journal")) {
    for (const tab of journalTabs) links.set(tab.url, tab.title);
  }
  return links;
}

export function relatedManualPages(topic: string, visibleLinks: ReadonlyMap<string, string>) {
  return (menuRoutes[topic] ?? []).flatMap((url) => {
    const title = visibleLinks.get(url);
    return title ? [{ title, url }] : [];
  });
}
