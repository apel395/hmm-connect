import DataWorkspace from "@/components/workspace/DataWorkspace";
import ReportUnitPicker from "@/components/reports/ReportUnitPicker";
import InventoryPrintButton from "@/components/print/InventoryPrintButton";
import { inventoryPeriodValuationReport, lowStockReport, warehouseMovementReport } from "@/modules/warehouse/inventory/print/reports";
import InventoryReportHeading from "@/components/print/InventoryReportHeading";
import { Fragment, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import api from "@/api/client";
import { ExportButton } from "@/components/common/ReportActions";
import ReportPicker from "@/components/reports/ReportPicker";
import CoaMappingPanel from "@/components/reports/CoaMappingPanel";
import useAuthStore from "@/store/auth";
import { collectAllPages, numberOrBlank, writeExcelWorkbook } from "@/utils/excelWorkbook";
import PageHeader from "@/components/common/PageHeader";
import ModuleSummary from "@/components/common/ModuleSummary";
import Card from "@/components/ui/Card";
import Loading from "@/components/ui/Loading";
import Pagination from "@/components/datatable/Pagination";
import Empty from "@/components/ui/Empty";
import Button from "@/components/ui/Button";
import { warehouseErrorMessage } from "@/modules/warehouse/errors";
import { inventoryApi } from "../api";
import InventoryAccountFilter from "../components/InventoryAccountFilter";
import { warehouseApi } from "@/modules/master/warehouses/api/warehouseApi";
import { collectReportPages } from "@/utils/inventoryPrint";
import { groupInventoryRowsByAccount } from "../accountGroups";
import { todayLocal } from "@/utils/dateConstraints";
import { formatMoney } from "@/utils/formatMoney";

const money = (v: unknown) => formatMoney(v ?? 0);
const num = (v: unknown) => Number(v ?? 0).toLocaleString("id-ID");
const sum = (rows: PeriodRow[], key: string) => rows.reduce((value, row) => value + Number(row[key] ?? 0), 0);

type Section = "valuation" | "low-stock" | "by-warehouse";
type PeriodRow = Record<string, any> & {
  id: number;
  inventory_account_code?: string | null;
  inventory_account_name?: string | null;
  closing_value?: number | string;
};

const LOW_STOCK_PAGE_SIZE = 100;
const compactField = "inv-field";

export default function InventoryReportsPage() {
  const [unit,setUnit]=useState("");
  const [account, setAccount] = useState("");
  const accounts = useQuery({ queryKey: ["inventory-coa-filter"], queryFn: inventoryApi.accounts });
  const selectedAccount = accounts.data?.find((row) => String(row.id) === account);
  const accountLabel = selectedAccount ? `${selectedAccount.account_number} · ${selectedAccount.account_name}` : "All inventory accounts";
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSection = searchParams.get("section");
  const initialSection: Section = requestedSection === "by-warehouse" || requestedSection === "low-stock" ? requestedSection : "valuation";
  const [section, setSection] = useState<Section>(initialSection);
  useEffect(() => {
    const next = searchParams.get("section");
    if (next === "valuation" || next === "by-warehouse" || next === "low-stock") {
      setSection(next);
      setLowStockPage(1);
    }
  }, [searchParams]);
  const [from,setFrom]=useState(()=>todayLocal().slice(0,8)+'01');
  const [to,setTo]=useState(todayLocal);
  const [lowStockPage, setLowStockPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const canManage = useAuthStore((state) => state.hasPermission("finance.manage"));

  const valid = !!from && !!to && from <= to;
  const lowStockScope = { as_of: to || undefined, business_unit_id: Number(unit) || undefined, account_id: Number(account) || undefined };
  const periodParams = { date_from: from, date_to: to, business_unit_id: Number(unit)||undefined, account_id: Number(account) || undefined };
  const periodQuery = useQuery({
    queryKey: ["inventory-report-period", periodParams],
    queryFn: async () => (await api.get('/inventory/period-report', { params: { ...periodParams, page:1, page_size:1 } })).data,
    enabled: valid && (section === "valuation" || section === "by-warehouse"),
  });
  const periodData: any = periodQuery.data ?? {};
  const valuationRows = useQuery({
    queryKey: ["inventory-report-valuation-rows", periodParams],
    queryFn: () => collectReportPages<PeriodRow>(async (page) => (await api.get('/inventory/period-report', { params: { ...periodParams, page, page_size: 100 } })).data),
    enabled: valid && section === "valuation",
  });
  const valuationItems = valuationRows.data?.items ?? [];
  const valuationGroups = groupInventoryRowsByAccount(valuationItems);
  const overall = useQuery({
    queryKey: ["inventory-report-overall",lowStockScope],
    queryFn: async () => (await inventoryApi.list({ ...lowStockScope, page: 1, page_size: 1 })).data,
    enabled: section === "low-stock",
  });
  const overallData: any = overall.data ?? {};
  const overallSummary = overallData.summary ?? {};

  const lowStock = useQuery({
    queryKey: ["inventory-report-low-stock", lowStockScope, lowStockPage],
    queryFn: async () => (await inventoryApi.list({ ...lowStockScope, page: lowStockPage, page_size: LOW_STOCK_PAGE_SIZE, health: "LOW_STOCK" })).data,
    enabled: section === "low-stock",
  });
  const lowStockData: any = lowStock.data ?? {};
  const lowStockItems: any[] = lowStockData.items ?? [];

  const warehouseNames = useQuery({
    queryKey: ["inventory-report-warehouses"],
    queryFn: async (): Promise<{ id: number; code: string }[]> => (await warehouseApi.list()).data,
    enabled: section === "by-warehouse",
  });
  const warehouseCodes = new Map((warehouseNames.data ?? []).map((warehouse) => [warehouse.id, warehouse.code]));

  const byWarehouse = useQuery({
    queryKey: ["inventory-report-by-warehouse-period", periodParams],
    queryFn: async () => {
      const data = await collectReportPages<PeriodRow>(async (page) => (await api.get('/inventory/period-report', { params: { ...periodParams, page, page_size: 100 } })).data);
      const groupedWarehouses = new Map<number, any>();
      for (const row of data.items) {
        const id = Number(row.warehouse_id);
        const current = groupedWarehouses.get(id) ?? {
          id,
          name: row.warehouse,
          opening_value: 0,
          in_value: 0,
          out_value: 0,
          closing_value: 0,
          accounts: {},
        };
        current.opening_value += Number(row.opening_value ?? 0);
        current.in_value += Number(row.in_value ?? 0);
        current.out_value += Number(row.out_value ?? 0);
        current.closing_value += Number(row.closing_value ?? 0);
        const key = row.inventory_account_code || "unmapped";
        const label = row.inventory_account_code ? `${row.inventory_account_code} — ${row.inventory_account_name || "Inventory"}` : "Unmapped inventory account";
        current.accounts[key] = current.accounts[key] ?? { label, closing: 0 };
        current.accounts[key].closing += Number(row.closing_value ?? 0);
        groupedWarehouses.set(id, current);
      }
      return [...groupedWarehouses.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    },
    enabled: valid && section === "by-warehouse",
  });
  const byWarehouseData = byWarehouse.data ?? [];
  const accountColumns = (() => {
    const accounts = new Map<string, string>();
    for (const row of byWarehouseData) for (const [key, account] of Object.entries(row.accounts as Record<string, { label: string }>)) if (!accounts.has(key)) accounts.set(key, account.label);
    return [...accounts].sort(([a], [b]) => (a === "unmapped" ? "\uffff" : a).localeCompare(b === "unmapped" ? "\uffff" : b));
  })();

  const activeQueries = section === "valuation" ? [periodQuery, valuationRows]
    : section === "by-warehouse" ? [periodQuery, byWarehouse]
    : [overall, lowStock];
  const show = activeQueries.some((query) => query.isLoading);
  const failed = activeQueries.find((query) => query.isError);
  const printDisabled = show || Boolean(failed) || (section !== "low-stock" && !valid);
  const context = `${section === "low-stock" ? `As of: ${to || "Current"}` : `${from} to ${to}`} · COA: ${accountLabel}`;
  const lowStockTotal = lowStockData.total_items ?? 0;
  const lowStockPages = Math.max(lowStockData.total_pages ?? 1, 1);

  const exportExcel = async () => {
    setExporting(true);
    try {
      if (section === "valuation" || section === "by-warehouse") {
        const rows = await collectAllPages<PeriodRow>(async (page) => {
          const payload = (await api.get("/inventory/period-report", { params: { ...periodParams, page, page_size: 100 } })).data;
          return { items: payload.items ?? [], total_pages: Number(payload.total_pages ?? 0), total_items: Number(payload.total_items ?? 0) };
        });
        if (section === "valuation") {
          const sheetRows = rows.map((row) => [
            row.inventory_account_code ?? "Unmapped",
            row.inventory_account_name ?? "",
            row.product_code ?? "",
            row.product_name ?? "",
            row.warehouse ?? "",
            row.uom ?? "",
            numberOrBlank(row.opening_value) ?? 0,
            numberOrBlank(row.in_value) ?? 0,
            numberOrBlank(row.out_value) ?? 0,
            numberOrBlank(row.closing_value) ?? 0,
          ]);
          const totals = ["TOTAL", null, null, null, null, null,
            sheetRows.reduce((sum, row) => sum + Number(row[6] ?? 0), 0),
            sheetRows.reduce((sum, row) => sum + Number(row[7] ?? 0), 0),
            sheetRows.reduce((sum, row) => sum + Number(row[8] ?? 0), 0),
            sheetRows.reduce((sum, row) => sum + Number(row[9] ?? 0), 0),
          ];
          writeExcelWorkbook("inventory-valuation", [{
            name: "Valuation",
            headers: ["COA Code", "COA Account", "Item Code", "Item", "Warehouse", "UOM", "Opening", "In", "Out", "Closing"],
            rows: sheetRows,
            totals: [totals],
            widths: [16, 28, 16, 34, 22, 8, 18, 18, 18, 18],
            formats: { 6: "#,##0.00", 7: "#,##0.00", 8: "#,##0.00", 9: "#,##0.00" },
          }]);
        } else {
          const grouped = new Map<number, { name: string; opening: number; inValue: number; outValue: number; closing: number; accounts: Record<string, number> }>();
          for (const row of rows) {
            const id = Number(row.warehouse_id);
            const current = grouped.get(id) ?? { name: row.warehouse, opening: 0, inValue: 0, outValue: 0, closing: 0, accounts: {} as Record<string, number> };
            current.opening += Number(row.opening_value ?? 0);
            current.inValue += Number(row.in_value ?? 0);
            current.outValue += Number(row.out_value ?? 0);
            current.closing += Number(row.closing_value ?? 0);
            const key = row.inventory_account_code || "Unmapped";
            current.accounts[key] = (current.accounts[key] ?? 0) + Number(row.closing_value ?? 0);
            grouped.set(id, current);
          }
          const accountKeys = [...new Set(rows.map((row) => row.inventory_account_code || "Unmapped"))].sort();
          const warehouseRows = [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name)).map((row) => [
            row.name, row.opening, row.inValue, row.outValue, row.closing, ...accountKeys.map((key) => row.accounts[key] ?? 0),
          ]);
          const totals = ["TOTAL", ...warehouseRows.reduce<number[]>((sums, row) => sums.map((sum, index) => sum + Number(row[index + 1] ?? 0)), [0, 0, 0, 0, ...accountKeys.map(() => 0)])];
          writeExcelWorkbook("inventory-by-warehouse", [{
            name: "By Warehouse",
            headers: ["Warehouse", "Opening", "In", "Out", "Closing", ...accountKeys],
            rows: warehouseRows.map((row) => row as (string | number)[]),
            totals: [totals],
            widths: [30, 18, 18, 18, 18, ...accountKeys.map(() => 18)],
            formats: Object.fromEntries(Array.from({ length: accountKeys.length + 4 }, (_, index) => [index + 1, "#,##0.00"])),
          }]);
        }
      } else {
        const rows = await collectAllPages<Record<string, any>>(async (page) => {
          const payload = (await inventoryApi.list({ ...lowStockScope, page, page_size: LOW_STOCK_PAGE_SIZE, health: "LOW_STOCK" })).data;
          return { items: payload.items ?? [], total_pages: Number(payload.total_pages ?? 0), total_items: Number(payload.total_items ?? 0) };
        });
        const sheetRows = rows.map((row) => [
          row.product_code ?? "",
          row.product_name ?? "",
          row.warehouse_name ?? "",
          numberOrBlank(row.quantity) ?? 0,
          numberOrBlank(row.minimum_stock) ?? 0,
          numberOrBlank(row.shortage) ?? 0,
          row.uom ?? "",
        ]);
        writeExcelWorkbook("inventory-low-stock", [{
          name: "Low Stock",
          headers: ["Product Code", "Product", "Warehouse", "On Hand", "Minimum", "Shortage", "UOM"],
          rows: sheetRows,
          widths: [16, 36, 24, 14, 14, 14, 8],
          formats: { 3: "#,##0.####", 4: "#,##0.####", 5: "#,##0.####" },
        }]);
      }
    } catch {
      toast.error("Inventory Excel export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <DataWorkspace area="Inventory" className="inventory-print-report ">
    <InventoryReportHeading title="Inventory Reports" context={context} />
      <PageHeader
        title="Inventory Reports" inlineControls={<ReportUnitPicker value={unit} onChange={(value) => { setUnit(value); setLowStockPage(1); }} />}
        description="Stock valuation, movement and low-stock health · IDR"
        actions={<>
          <ReportPicker />
          {canManage && <button type="button" className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50" title="COA Mapping" aria-label="COA Mapping" onClick={() => setMappingOpen(true)}><ShieldCheck size={14} /> COA Mapping</button>}
          <ExportButton scope="filtered" format="excel" label="Excel" disabled={printDisabled || exporting} loading={exporting} onClick={exportExcel} />
          <InventoryPrintButton disabled={printDisabled} loadReport={() => {
            if (section === "low-stock") return lowStockReport(lowStockScope, context);
            return (section === "by-warehouse" ? warehouseMovementReport : inventoryPeriodValuationReport)(periodParams, context);
          }} />
        </>}
      />
      <div className="inventory-report-toolbar print:hidden" aria-label="Inventory report toolbar">
        <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">Report
          <select className={`${compactField} max-w-[190px]`} value={section} onChange={(e) => {
            const next = e.target.value as Section;
            setSection(next);
            setLowStockPage(1);
            setSearchParams((current) => {
              const params = new URLSearchParams(current);
              if (next === "valuation") params.delete("section");
              else params.set("section", next);
              return params;
            }, { replace: true });
          }}>
            <option value="valuation">Valuation Summary</option>
            <option value="by-warehouse">Valuation by Warehouse</option>
            <option value="low-stock">Low Stock / Reorder</option>
          </select>
        </label>
        {section !== "low-stock" && (
          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">From<input type="date" aria-label="From date" className={compactField} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        )}
        <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">{section === "low-stock" ? "As of" : "To"}<input type="date" aria-label={section === "low-stock" ? "Stock as of" : "To date"} className={compactField} value={to} min={section === "low-stock" ? undefined : from} onChange={(e) => { setTo(e.target.value); setLowStockPage(1); }} /></label>
        <InventoryAccountFilter inline accounts={accounts} value={account} onChange={(value) => { setAccount(value); setLowStockPage(1); }} inputClassName={`${compactField} max-w-64`} />
      </div>

      {section !== "low-stock" && !valid ? (
        <p role="alert" className="text-sm text-red-700">Choose a valid date range.</p>
      ) : failed ? (
        <Card className="flex flex-wrap items-center gap-2 p-3 text-sm text-red-700" role="alert">
          {warehouseErrorMessage(failed.error, "Inventory report could not be loaded.")}
          <Button size="sm" variant="outline" onClick={() => void failed.refetch()}>Retry</Button>
        </Card>
      ) : show ? <Loading /> : section === "valuation" && !valuationItems.length ? (
        <Empty title="No stock lines found" description="Adjust the date range or business unit." />
      ) : section === "by-warehouse" && !byWarehouseData.length ? (
        <Empty title="No warehouse stock lines found" description="Adjust the date range or business unit." />
      ) : section === "valuation" ? (
        <div className="workspace-body">
          <div className="workspace-summary">
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Opening Value</div><div className="mt-2 text-2xl font-bold">{money(periodData.summary?.opening_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Incoming</div><div className="mt-2 text-2xl font-bold text-emerald-700">{money(periodData.summary?.in_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Outgoing</div><div className="mt-2 text-2xl font-bold text-amber-700">{money(periodData.summary?.out_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Closing Value</div><div className="mt-2 text-2xl font-bold">{money(periodData.summary?.closing_value)}</div></Card>
          </div>
          <Card className="workspace-data workspace-table-scroll p-0">
            <div className="workspace-table-caption">
              <span>Items by inventory COA ({from} to {to})</span>
              <span className="caption-meta">{valuationItems.length} lines · {valuationGroups.length} {valuationGroups.length === 1 ? "account" : "accounts"}</span>
            </div>
            <table className="inventory-report-grid w-full text-sm">
              <thead><tr className="border-b text-slate-500">
                <th className="px-4 py-2 text-left">Item</th>
                <th className="px-4 py-2 text-left">Warehouse</th>
                <th className="px-4 py-2 text-left">UOM</th>
                <th className="px-4 py-2 text-right">Opening</th>
                <th className="px-4 py-2 text-right">In</th>
                <th className="px-4 py-2 text-right">Out</th>
                <th className="px-4 py-2 text-right">Closing</th>
              </tr></thead>
              <tbody>
                {valuationGroups.map((group) => {
                  const rows = [...group.rows].sort((a, b) => String(a.product_code).localeCompare(String(b.product_code)) || String(a.warehouse).localeCompare(String(b.warehouse)));
                  return <Fragment key={group.key || "unmapped"}>
                    <tr className="border-t bg-slate-100">
                      <td colSpan={7} className="px-4 py-2">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="font-semibold">{group.label}</span>
                          <span className="text-xs font-normal text-slate-500">{rows.length} lines · Closing {money(sum(rows, "closing_value"))}</span>
                        </div>
                      </td>
                    </tr>
                    {rows.map((row) => (
                      <tr key={row.id} className="border-t">
                        <td className="inventory-report-item px-4 py-2" title={row.product_name}><span className="font-medium">{row.product_code}</span><span className="inventory-report-item-name text-slate-500"> — {row.product_name}</span></td>
                        <td className="whitespace-nowrap px-4 py-2">{row.warehouse}</td>
                        <td className="px-4 py-2">{row.uom}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right">{money(row.opening_value)}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right text-emerald-700">{money(row.in_value)}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right text-amber-700">{money(row.out_value)}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right font-medium">{money(row.closing_value)}</td>
                      </tr>
                    ))}
                    <tr className="border-t bg-slate-50 font-medium">
                      <td colSpan={3} className="px-4 py-2 text-right text-slate-500">Subtotal</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">{money(sum(rows, "opening_value"))}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right text-emerald-700">{money(sum(rows, "in_value"))}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right text-amber-700">{money(sum(rows, "out_value"))}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">{money(sum(rows, "closing_value"))}</td>
                    </tr>
                  </Fragment>;
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold">
                  <td colSpan={3} className="px-4 py-2 text-right">Grand total</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">{money(sum(valuationItems, "opening_value"))}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right text-emerald-700">{money(sum(valuationItems, "in_value"))}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right text-amber-700">{money(sum(valuationItems, "out_value"))}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">{money(sum(valuationItems, "closing_value"))}</td>
                </tr>
              </tfoot>
            </table>
          </Card>
        </div>
      ) : section === "by-warehouse" ? (
        <Card className="workspace-data workspace-table-scroll p-0">
          <div className="workspace-table-caption">
            <span>Valuation by Warehouse ({from} to {to})</span>
            <span className="caption-meta">{byWarehouseData.length} warehouses · {accountColumns.length} {accountColumns.length === 1 ? "inventory account" : "inventory accounts"}</span>
          </div>
          <table className="inventory-report-grid w-full text-left text-sm">
            <thead><tr className="border-b text-slate-500"><th className="px-4 py-3">Warehouse</th><th className="px-4 py-3 text-right">Opening</th><th className="px-4 py-3 text-right">In</th><th className="px-4 py-3 text-right">Out</th><th className="px-4 py-3 text-right">Closing</th>{accountColumns.map(([code, label]) => {
              const [codePart, ...nameParts] = label.split(" — ");
              const name = code === "unmapped" ? "inventory account" : nameParts.join(" — ") || "Inventory";
              return <th key={code} className="px-4 py-3 text-right align-bottom" title={label}><span className="block font-mono text-[11px]">{code === "unmapped" ? "Unmapped" : codePart}</span><span className="block text-[10px] font-normal normal-case text-slate-500">{name}</span></th>;
            })}</tr></thead>
            <tbody>
              {byWarehouseData.map((row:any) => (
                <tr key={row.id} className="border-t">
                  <td className="px-4 py-3"><span className="font-semibold">{row.name}</span>{warehouseCodes.get(row.id) && <span className="text-slate-500"> ({warehouseCodes.get(row.id)})</span>}</td>
                  <td className="px-4 py-3 text-right">{money(row.opening_value)}</td>
                  <td className="px-4 py-3 text-right text-emerald-700">{money(row.in_value)}</td>
                  <td className="px-4 py-3 text-right text-amber-700">{money(row.out_value)}</td>
                  <td className="px-4 py-3 text-right font-semibold">{money(row.closing_value)}</td>
                  {accountColumns.map(([code]) => <td key={code} className="px-4 py-3 text-right">{money(row.accounts[code]?.closing ?? 0)}</td>)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold">
                <td className="px-4 py-3">Grand total</td>
                <td className="px-4 py-3 text-right">{money(sum(byWarehouseData, "opening_value"))}</td>
                <td className="px-4 py-3 text-right">{money(sum(byWarehouseData, "in_value"))}</td>
                <td className="px-4 py-3 text-right">{money(sum(byWarehouseData, "out_value"))}</td>
                <td className="px-4 py-3 text-right">{money(sum(byWarehouseData, "closing_value"))}</td>
                {accountColumns.map(([code]) => <td key={code} className="px-4 py-3 text-right">{money(byWarehouseData.reduce((value, row) => value + Number(row.accounts[code]?.closing ?? 0), 0))}</td>)}
              </tr>
            </tfoot>
          </table>
        </Card>
      ) : (
        <div className="workspace-body">
        <ModuleSummary metrics={[
          { label: "Low Stock", value: num(lowStockTotal), note: "Stock at or below minimum threshold" },
          { label: "Stock Lines", value: num(overallSummary.stock_lines), note: "Warehouse stock lines" },
          { label: "Stock Value", value: money(overallSummary.stock_value), note: "Current stock value · IDR" },
        ]} />
        <Card className="workspace-data workspace-table-scroll p-0">
          <div className="workspace-table-caption">
            <span>Low Stock / Reorder (as of {to})</span>
            <span className="caption-meta">{num(lowStockTotal)} low-stock lines</span>
          </div>
          {lowStockItems.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No warehouse stock is at or below its minimum threshold.</div>
          ) : (
            <table className="inventory-report-grid w-full text-left text-sm">
              <thead><tr className="border-b text-slate-500"><th className="px-4 py-3">Product</th><th className="px-4 py-3">Warehouse</th><th className="px-4 py-3 text-right">On Hand</th><th className="px-4 py-3 text-right">Minimum</th><th className="px-4 py-3 text-right">Shortage</th></tr></thead>
              <tbody>
                {lowStockItems.map((row:any) => (
                  <tr key={row.id} className="border-t">
                    <td className="inventory-report-item px-4 py-3" title={row.product_name}><span className="font-medium">{row.product_code}</span><span className="inventory-report-item-name text-slate-500"> — {row.product_name}</span></td>
                    <td className="px-4 py-3">{row.warehouse_name}</td>
                    <td className="px-4 py-3 text-right">{num(row.quantity)} {row.uom}</td>
                    <td className="px-4 py-3 text-right">{num(row.minimum_stock)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-red-700">{num(row.shortage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        {lowStockTotal > 0 && (
          <Pagination page={lowStockPage} pages={lowStockPages} total={lowStockTotal} pageSize={LOW_STOCK_PAGE_SIZE} noun="stock lines" onChange={setLowStockPage} />
        )}
        </div>
      )}
      <CoaMappingPanel open={mappingOpen} onClose={() => setMappingOpen(false)} mode="posting" selectedAccountId={Number(account) || null} selectedAccountLabel={accountLabel} canManage={canManage} />
    </DataWorkspace>
  );
}
