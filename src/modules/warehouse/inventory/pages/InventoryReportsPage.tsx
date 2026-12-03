import DataWorkspace from "@/components/workspace/DataWorkspace";
import { listLocations } from "@/modules/admin/organization/api";
import ReportUnitButtons from "@/components/reports/ReportUnitButtons";
import InventoryPrintButton from "@/components/print/InventoryPrintButton";
import { inventoryPeriodValuationReport, lowStockReport, warehouseMovementReport } from "@/modules/warehouse/inventory/print/reports";
import InventoryReportHeading from "@/components/print/InventoryReportHeading";
import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/api/client";
import PageHeader from "@/components/common/PageHeader";
import Card from "@/components/ui/Card";
import Loading from "@/components/ui/Loading";
import Badge from "@/components/ui/Badge";
import { inventoryApi } from "../api";
import { warehouseApi } from "@/modules/master/warehouses/api/warehouseApi";
import { collectReportPages } from "@/utils/inventoryPrint";
import { groupInventoryRowsByAccount } from "../accountGroups";
import { todayLocal } from "@/utils/dateConstraints";

const money = (v: unknown) => "Rp " + Number(v ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: unknown) => Number(v ?? 0).toLocaleString("id-ID");
const sum = (rows: PeriodRow[], key: string) => rows.reduce((value, row) => value + Number(row[key] ?? 0), 0);

type Section = "valuation" | "low-stock" | "by-warehouse";
type PeriodRow = Record<string, any> & {
  id: number;
  inventory_account_code?: string | null;
  inventory_account_name?: string | null;
  closing_value?: number | string;
};

const input = "h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm";

export default function InventoryReportsPage() {
  const [unit,setUnit]=useState("");
  const [section, setSection] = useState<Section>("valuation");
  const [from,setFrom]=useState(()=>todayLocal().slice(0,8)+'01');
  const [to,setTo]=useState(todayLocal);

  const warehousesQuery = useQuery({
    queryKey: ["inventory-report-warehouses"],
    queryFn: async () => (await warehouseApi.list()).data,
  });
  const availableLocations = useQuery({queryKey:["inventory-report-locations",unit],queryFn:()=>listLocations({business_unit_id:Number(unit)||undefined,is_active:true})});
  const warehouses: any[] = (warehousesQuery.data ?? []).filter((w:any)=>!unit||(availableLocations.data??[]).some(loc=>loc.id===w.location_id));

  const valid = !!from && !!to && from <= to;
  const periodParams = { date_from: from, date_to: to, business_unit_id: Number(unit)||undefined };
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
    queryKey: ["inventory-report-overall",unit,to],
    queryFn: async () => (await inventoryApi.list({ page: 1, page_size: 100, as_of: to || undefined, business_unit_id:Number(unit)||undefined })).data,
    enabled: section === "low-stock",
  });
  const overallData: any = overall.data ?? {};
  const overallSummary = overallData.summary ?? {};

  const lowStock = useQuery({
    queryKey: ["inventory-report-low-stock",unit,to],
    queryFn: async () => (await inventoryApi.list({ page: 1, page_size: 100, as_of: to || undefined, business_unit_id:Number(unit)||undefined, health: "LOW_STOCK" })).data,
    enabled: section === "low-stock",
  });
  const lowStockData: any = lowStock.data ?? {};
  const lowStockItems: any[] = lowStockData.items ?? [];

  const byWarehouse = useQuery({
    queryKey: ["inventory-report-by-warehouse-period", warehouses.map(w=>w.id).join(","), periodParams],
    queryFn: async () => {
      const data = await collectReportPages<PeriodRow>(async (page) => (await api.get('/inventory/period-report', { params: { ...periodParams, page, page_size: 100 } })).data);
      const warehouseById = new Map(warehouses.map((w:any) => [Number(w.id), w]));
      const groupedWarehouses = new Map<number, any>();
      for (const row of data.items) {
        const id = Number(row.warehouse_id);
        const warehouse = warehouseById.get(id);
        const current = groupedWarehouses.get(id) ?? {
          id,
          code: warehouse?.code ?? "",
          name: warehouse?.name ?? row.warehouse,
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
    enabled: valid && section === "by-warehouse" && warehouses.length > 0,
  });
  const byWarehouseData = byWarehouse.data ?? [];
  const accountColumns = (() => {
    const accounts = new Map<string, string>();
    for (const row of byWarehouseData) for (const [key, account] of Object.entries(row.accounts as Record<string, { label: string }>)) if (!accounts.has(key)) accounts.set(key, account.label);
    return [...accounts].sort(([a], [b]) => (a === "unmapped" ? "\uffff" : a).localeCompare(b === "unmapped" ? "\uffff" : b));
  })();

  const show = section === "valuation" ? periodQuery.isLoading || valuationRows.isLoading : section === "by-warehouse" ? warehousesQuery.isLoading || byWarehouse.isLoading : (overall.isLoading || lowStock.isLoading);
  const context = section === "low-stock" ? `Report: low-stock · As of: ${to || "Current"}` : `Report: ${section} · ${from} to ${to}`;
  const printDisabled = section !== "low-stock" && !valid;

  return (
    <DataWorkspace area="Inventory" className="inventory-print-report ">
    <InventoryReportHeading title={"Inventory Reports"} context={context} rows={section === "low-stock" ? lowStockItems.length : undefined} total={section === "low-stock" ? lowStockData.total_items : undefined}/>
      <PageHeader  actions={<InventoryPrintButton disabled={printDisabled} loadReport={() => (section === "low-stock" ? lowStockReport : section === "by-warehouse" ? warehouseMovementReport : inventoryPeriodValuationReport)({date_from:from,date_to:to,business_unit_id:Number(unit)||undefined}, section === "low-stock" ? `As of: ${to || "Current"}` : `${from} to ${to}`)}/>} title="Inventory Reports" description="Stock valuation and movement by inventory account (COA) with a date range." />
      <ReportUnitButtons value={unit} onChange={setUnit}/>
      <Card className="p-4 print:hidden">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-500">Report</span>
            <select className={input} value={section} onChange={(e) => setSection(e.target.value as Section)}>
              <option value="valuation">Valuation Summary</option>
              <option value="by-warehouse">Valuation by Warehouse</option>
              <option value="low-stock">Low Stock / Reorder</option>
            </select>
          </label>
          {section !== "low-stock" && (
            <label className="block"><span className="mb-1 block text-xs font-medium text-slate-500">From</span><input type="date" className={input} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          )}
          <label className="block"><span className="mb-1 block text-xs font-medium text-slate-500">{section === "low-stock" ? "Stock as of" : "To"}</span><input type="date" className={input} value={to} min={section === "low-stock" ? undefined : from} onChange={(e) => setTo(e.target.value)} /></label>
          {section !== "low-stock" ? (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Badge variant="success">{num(periodData.total_items ?? 0)} lines</Badge>
              <Badge variant="secondary">Closing {money(periodData.summary?.closing_value)}</Badge>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Badge variant="success">{num(overallSummary.stock_lines ?? 0)} stock lines</Badge>
              <Badge variant="secondary">{money(overallSummary.stock_value)}</Badge>
              <Badge variant="danger">{num(overallSummary.low_stock ?? 0)} low stock</Badge>
            </div>
          )}
        </div>
      </Card>

      {show ? <Loading /> : section === "valuation" ? (
        <div className="workspace-body">
          <div className="workspace-summary">
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Opening Value</div><div className="mt-2 text-2xl font-bold">{money(periodData.summary?.opening_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Incoming</div><div className="mt-2 text-2xl font-bold text-emerald-700">{money(periodData.summary?.in_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Outgoing</div><div className="mt-2 text-2xl font-bold text-amber-700">{money(periodData.summary?.out_value)}</div></Card>
            <Card className="p-4"><div className="text-xs uppercase tracking-wide text-slate-500">Closing Value</div><div className="mt-2 text-2xl font-bold">{money(periodData.summary?.closing_value)}</div></Card>
          </div>
          <Card className="workspace-data workspace-table-scroll p-0">
            <div className="border-b px-4 py-3 font-semibold">Items by inventory COA ({from} to {to})</div>
            <table className="w-full text-sm">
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
                        <td className="whitespace-nowrap px-4 py-2"><span className="font-medium">{row.product_code}</span><span className="text-slate-500"> — {row.product_name}</span></td>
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
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b text-slate-500"><th className="px-4 py-3">Warehouse</th><th className="px-4 py-3 text-right">Opening</th><th className="px-4 py-3 text-right">In</th><th className="px-4 py-3 text-right">Out</th><th className="px-4 py-3 text-right">Closing</th>{accountColumns.map(([code, label]) => <th key={code} className="px-4 py-3 text-right font-mono text-[11px]" title={label}>{code || "Unmapped"}</th>)}</tr></thead>
            <tbody>
              {byWarehouseData.map((row:any) => (
                <tr key={row.id} className="border-t">
                  <td className="px-4 py-3"><span className="font-semibold">{row.name}</span> <span className="text-slate-400">({row.code})</span></td>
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
        <Card className="workspace-data workspace-table-scroll p-0">
          {lowStockItems.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No warehouse stock is at or below its minimum threshold.</div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b text-slate-500"><th className="px-4 py-3">Product</th><th className="px-4 py-3">Warehouse</th><th className="px-4 py-3 text-right">On Hand</th><th className="px-4 py-3 text-right">Minimum</th><th className="px-4 py-3 text-right">Shortage</th></tr></thead>
              <tbody>
                {lowStockItems.map((row:any) => (
                  <tr key={row.id} className="border-t">
                    <td className="px-4 py-3"><span className="font-semibold">{row.product_name}</span> <span className="text-slate-400">({row.product_code})</span></td>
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
      )}
    </DataWorkspace>
  );
}
