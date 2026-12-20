import PurchasingPagePrintButton from "@/components/print/PurchasingPagePrintButton";
import ReportUnitButtons from "@/components/reports/ReportUnitButtons";
import ReportPicker from "@/components/reports/ReportPicker";
import PurchasingExceptionPanel from "./PurchasingExceptionPanel";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import PageHeader from "@/components/common/PageHeader";
import { ExportButton } from "@/components/common/ReportActions";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Loading from "@/components/ui/Loading";
import Badge from "@/components/ui/Badge";
import useAuthStore from "@/store/auth";
import { canAccess } from "@/lib/access";
import ForbiddenPage from "@/pages/errors/ForbiddenPage";
import { purchasingReportsApi, type PriceHistoryRow } from "./api";
import { collectAllPages, excelDate, numberOrBlank, writeExcelWorkbook } from "@/utils/excelWorkbook";

const PURCHASING_REPORT_ROLES = ["SYSTEM_ADMINISTRATOR", "PURCHASING", "WAREHOUSE", "FINANCE", "GENERAL_MANAGER", "AUDITOR"];
const money = (v: unknown) => "Rp " + Number(v ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: unknown) => Number(v ?? 0).toLocaleString("id-ID");
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);

function statusBadge(status: string): { label: string; variant: "default" | "warning" | "success" | "primary" | "info" | "outline" | "danger" | "secondary" } {
  switch (status) {
    case "APPROVED": return { label: "Approved", variant: "primary" };
    case "OPEN": return { label: "Open", variant: "warning" };
    case "RECEIVED": return { label: "Received", variant: "success" };
    case "POSTED": return { label: "Posted", variant: "success" };
    case "PARTIALLY_RECEIVED": return { label: "Partially Received", variant: "info" };
    case "DRAFT": return { label: "Draft", variant: "secondary" };
    case "SUBMITTED": return { label: "Submitted", variant: "info" };
    case "COMPLETED": return { label: "Completed", variant: "success" };
    case "CLOSED": return { label: "Closed", variant: "default" };
    case "CANCELLED": case "REJECTED": return { label: status[0] + status.slice(1).toLowerCase(), variant: "danger" };
    default: return { label: status.replaceAll("_", " "), variant: "default" };
  }
}

export default function PurchasingReportsPage() {
  const user = useAuthStore((state) => state.user);
  const [unit, setUnit] = useState("");
  const [dateFrom, setDateFrom] = useState(monthStart());
  const [dateTo, setDateTo] = useState(today());
  const [historySearch, setHistorySearch] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const invalidRange = Boolean(dateFrom && dateTo && dateFrom > dateTo);
  const baseParams = { date_from: dateFrom, date_to: dateTo, business_unit_id: Number(unit) || undefined };

  const query = useQuery({
    queryKey: ["purchasing-report", dateFrom, dateTo, unit],
    queryFn: async () => (await purchasingReportsApi.summary(baseParams)).data,
    enabled: !invalidRange,
  });
  const history = useQuery({
    queryKey: ["purchasing-price-history", dateFrom, dateTo, unit, historySearch, historyPage],
    queryFn: () => purchasingReportsApi.priceHistory({
      ...baseParams,
      search: historySearch.trim() || undefined,
      page: historyPage,
      page_size: 20,
    }),
    enabled: !invalidRange,
  });
  const data: any = query.data ?? {};
  const allowed = data.allowed !== false;

  const topSuppliers: any[] = data.top_suppliers ?? [];
  const statusRows = (counts: Record<string, number>) => Object.entries(counts ?? {}).map(([status, count]) => ({ ...statusBadge(status), count: Number(count) })).sort((a: any, b: any) => b.count - a.count);
  const exportExcel = async () => {
    setExporting(true);
    try {
      const summary = query.data ?? (await purchasingReportsApi.summary(baseParams)).data;
      const rows = await collectAllPages<PriceHistoryRow>(async (page) => {
        const payload = await purchasingReportsApi.priceHistory({
          ...baseParams,
          search: historySearch.trim() || undefined,
          page,
          page_size: 100,
        });
        return { items: payload.items ?? [], total_pages: Number(payload.total_pages ?? 0), total_items: Number(payload.total_items ?? 0) };
      });
      const summaryRows: (string | number | null)[][] = [
        ["Requisitions total", numberOrBlank(summary.requisitions?.total) ?? 0, dateFrom, dateTo],
        ["Purchase orders total", numberOrBlank(summary.purchase_orders?.total) ?? 0, dateFrom, dateTo],
        ["Committed value", numberOrBlank(summary.purchase_orders?.committed_value) ?? 0, dateFrom, dateTo],
        ["Open POs", numberOrBlank(summary.purchase_orders?.open_count) ?? 0, dateFrom, dateTo],
        ["Open PO value", numberOrBlank(summary.purchase_orders?.open_value) ?? 0, dateFrom, dateTo],
        ["Receipts total", numberOrBlank(summary.receipts?.total) ?? 0, dateFrom, dateTo],
        ["Posted receipt value", numberOrBlank(summary.receipts?.posted_value) ?? 0, dateFrom, dateTo],
      ];
      const supplierRows = (summary.top_suppliers ?? []).map((row: any) => [
        row.supplier_name ?? "",
        numberOrBlank(row.receipt_count) ?? 0,
        numberOrBlank(row.received_value) ?? 0,
        numberOrBlank(summary.receipts?.posted_value) ? (Number(row.received_value ?? 0) / Number(summary.receipts.posted_value || 1)) : 0,
      ]);
      const historyRows = rows.map((row) => [
        excelDate(row.received_at?.slice(0, 10)),
        row.receipt_number,
        row.purchase_order_number ?? "",
        row.supplier_name ?? "",
        row.product_code ?? "",
        row.product_name ?? "",
        numberOrBlank(row.quantity) ?? 0,
        row.uom ?? "",
        numberOrBlank(row.unit_cost) ?? 0,
        numberOrBlank(row.line_value) ?? 0,
      ]);
      writeExcelWorkbook("purchasing-reports", [
        {
          name: "Summary",
          headers: ["Metric", "Value", "From", "To"],
          rows: summaryRows,
          widths: [28, 20, 12, 12],
          formats: { 1: "#,##0.00" },
        },
        {
          name: "Top Suppliers",
          headers: ["Supplier", "Receipts", "Received Value", "Share"],
          rows: supplierRows,
          widths: [34, 12, 20, 10],
          formats: { 2: "#,##0.00", 3: "0.00%" },
        },
        {
          name: "Price History",
          headers: ["Date", "Receipt", "PO", "Supplier", "Item Code", "Item", "Qty", "UOM", "Unit Cost", "Line Cost"],
          rows: historyRows,
          totals: historyRows.length ? [["TOTAL", null, null, null, null, null, null, null, null, historyRows.reduce((total, row) => total + Number(row[9] ?? 0), 0)]] : [],
          widths: [12, 18, 18, 30, 16, 36, 12, 8, 16, 18],
          formats: { 0: "yyyy-mm-dd", 6: "#,##0.####", 8: "#,##0.00", 9: "#,##0.00" },
        },
      ]);
    } catch {
      toast.error("Purchasing Excel export failed.");
    } finally {
      setExporting(false);
    }
  };

  const activeChips = [
    dateFrom && dateFrom !== monthStart() ? `From: ${dateFrom}` : null,
    dateTo && dateTo !== today() ? `To: ${dateTo}` : null,
    unit && `Unit: ${unit}`,
    historySearch.trim() && `Search: ${historySearch.trim()}`,
  ].filter(Boolean) as string[];

  if (!canAccess(user, PURCHASING_REPORT_ROLES, "reports.purchasing")) return <ForbiddenPage />;

  return (
    <DataWorkspace area="Reports" className="data-first">
      <PageHeader
        title="Purchasing Reports"
        description="Purchase requisition, purchase order and receiving activity summarized for the selected period."
        actions={<>
          <ReportPicker />
          <ExportButton scope="filtered" format="excel" label="Excel" disabled={invalidRange || exporting} loading={exporting} onClick={exportExcel} />
          <PurchasingPagePrintButton kind="PURCHASING_REPORT" />
        </>}
      />
      <div className="df-toolbar print:hidden" aria-label="Purchasing report toolbar">
        <ReportUnitButtons value={unit} onChange={(id) => { setUnit(id); setHistoryPage(1); }} />
        <label className="flex items-center gap-1 text-[11px] text-slate-600">From<input type="date" aria-label="From date" className="df-field" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setHistoryPage(1); }} /></label>
        <label className="flex items-center gap-1 text-[11px] text-slate-600">To<input type="date" aria-label="To date" className="df-field" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setHistoryPage(1); }} /></label>
        <div className="relative flex items-center">
          <input className="df-field w-[220px] pl-2" aria-label="Find item or supplier" placeholder="Code, name, supplier, receipt" value={historySearch} onChange={(event) => { setHistorySearch(event.target.value); setHistoryPage(1); }} />
        </div>
        <Badge variant="secondary">Last updated: {query.isSuccess && !query.isFetching ? "ready" : "loading"}</Badge>
        {invalidRange && <span role="alert" className="text-xs text-red-700">From date must be on or before To date.</span>}
      </div>
      {activeChips.length > 0 && <div className="df-chips print:hidden" aria-label="Active filters">{activeChips.map((chip) => <span key={chip} className="df-chip">{chip}</span>)}</div>}
      <PurchasingExceptionPanel businessUnitId={Number(unit) || undefined} dateFrom={dateFrom} dateTo={dateTo} />

      {query.isLoading ? <Loading message="Loading purchasing reports…" /> : !allowed || invalidRange ? null : (
        <>
          <div className="df-chips purchasing-summary print:hidden" aria-label="Purchasing report summary">
            <span className="df-chip">Requisitions <strong>{num(data.requisitions?.total ?? 0)}</strong></span>
            {statusRows(data.requisitions?.status_counts ?? {}).map((row: any) => <span key={`req-${row.label}`} className="df-chip">{row.label}: <strong>{num(row.count)}</strong></span>)}
            <span className="df-chip">Purchase Orders <strong>{num(data.purchase_orders?.total ?? 0)}</strong></span>
            <span className="df-chip">Committed <strong>{money(data.purchase_orders?.committed_value)}</strong></span>
            <span className="df-chip">Open POs <strong>{num(data.purchase_orders?.open_count ?? 0)}</strong> ({money(data.purchase_orders?.open_value)})</span>
            {statusRows(data.purchase_orders?.status_counts ?? {}).map((row: any) => <span key={`po-${row.label}`} className="df-chip">{row.label}: <strong>{num(row.count)}</strong></span>)}
            <span className="df-chip">Receipts <strong>{num(data.receipts?.total ?? 0)}</strong></span>
            <span className="df-chip">Posted value <strong>{money(data.receipts?.posted_value)}</strong></span>
            <span className="df-chip">Suppliers active <strong>{num(topSuppliers.length)}</strong></span>
            {statusRows(data.receipts?.status_counts ?? {}).map((row: any) => <span key={`rcpt-${row.label}`} className="df-chip">{row.label}: <strong>{num(row.count)}</strong></span>)}
          </div>

          <div className="workspace-table-stack purchasing-report-stack">
            <Card className="workspace-data workspace-table-scroll p-0">
              <table className="workspace-data-table w-full min-w-[640px] text-left text-xs">
                <thead><tr><th>#</th><th>Supplier</th><th className="text-right">Receipts</th><th className="text-right">Received Value</th><th className="text-right">Share</th></tr></thead>
                <tbody>
                  {topSuppliers.map((row, index) => (
                    <tr key={row.supplier_id}>
                      <td className="text-slate-400">{index + 1}</td>
                      <td className="font-medium">{row.supplier_name}</td>
                      <td className="text-right tabular-nums">{num(row.receipt_count)}</td>
                      <td className="text-right font-semibold tabular-nums">{money(row.received_value)}</td>
                      <td className="text-right"><Badge variant="primary">{num(((Number(row.received_value) || 0) / (Number(data.receipts?.posted_value) || 1)) * 100)}%</Badge></td>
                    </tr>
                  ))}
                  {!topSuppliers.length && <tr><td colSpan={5} className="p-6 text-center text-slate-500">No receipts in the selected period.</td></tr>}
                </tbody>
              </table>
              <div className="workspace-table-caption">Top Suppliers by Received Value</div>
            </Card>
            <Card className="workspace-data workspace-table-scroll p-0">
              <div className="workspace-table-caption flex items-center justify-between">
                <span>Purchase Price History · {num(history.data?.total_items ?? 0)} lines</span>
                <span className="font-normal text-slate-500">{history.data?.cost_basis ?? "Posted receiving lines, unit cost before tax"}</span>
              </div>
              {history.isError ? <p role="alert" className="p-4 text-sm text-red-700">Price history could not be loaded.</p> : history.isLoading ? <Loading /> : (
                <table className="workspace-data-table w-full min-w-[920px] text-left text-xs">
                  <thead><tr>
                    <th>Date / receipt</th><th>Item</th><th>Supplier</th>
                    <th className="text-right">Qty</th><th className="text-right">Unit cost</th><th className="text-right">Line cost</th>
                  </tr></thead>
                  <tbody>
                    {(history.data?.items ?? []).map((row) => (
                      <tr key={row.receipt_item_id}>
                        <td><div>{row.received_at.slice(0, 10)}</div><Link className="font-medium text-emerald-700 hover:underline" to={`/receiving/${row.receipt_id}`}>{row.receipt_number}</Link>{row.purchase_order_number && <div className="text-[10px] text-slate-500">{row.purchase_order_number}</div>}</td>
                        <td><div className="font-medium">{row.product_name}</div><div className="text-[10px] text-slate-500">{row.product_code}</div></td>
                        <td>{row.supplier_name}</td>
                        <td className="text-right tabular-nums">{num(row.quantity)} {row.uom}</td>
                        <td className="text-right font-medium tabular-nums">{money(row.unit_cost)}</td>
                        <td className="text-right tabular-nums">{money(row.line_value)}</td>
                      </tr>
                    ))}
                    {!history.data?.items.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">No posted receiving lines in this period.</td></tr>}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
          <div className="df-statusbar print:hidden" aria-label="Purchasing report status">
            <span><strong>{num(history.data?.total_items ?? 0)}</strong> price history lines</span>
            <span className="df-spacer" />
            <span>Page {historyPage} / {Math.max(1, history.data?.total_pages ?? 0)}</span>
            <Button size="sm" variant="outline" disabled={!history.data?.has_previous} onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}>‹</Button>
            <Button size="sm" variant="outline" disabled={!history.data?.has_next} onClick={() => setHistoryPage((page) => page + 1)}>›</Button>
          </div>
        </>
      )}
    </DataWorkspace>
  );
}
