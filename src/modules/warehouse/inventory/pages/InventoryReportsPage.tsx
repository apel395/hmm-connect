import DataWorkspace from "@/components/workspace/DataWorkspace";
import { listLocations } from "@/modules/admin/organization/api";
import ReportUnitButtons from "@/components/reports/ReportUnitButtons";
import InventoryPrintButton from "@/components/print/InventoryPrintButton";
import { inventoryPeriodValuationReport, lowStockReport, warehouseMovementReport } from "@/modules/warehouse/inventory/print/reports";
import InventoryReportHeading from "@/components/print/InventoryReportHeading";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/api/client";
import PageHeader from "@/components/common/PageHeader";
import Card from "@/components/ui/Card";
import Loading from "@/components/ui/Loading";
import Badge from "@/components/ui/Badge";
import { inventoryApi } from "../api";
import { warehouseApi } from "@/modules/master/warehouses/api/warehouseApi";
import { todayLocal } from "@/utils/dateConstraints";

const money = (v: unknown) => "Rp " + Number(v ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: unknown) => Number(v ?? 0).toLocaleString("id-ID");

type Section = "valuation" | "low-stock" | "by-warehouse";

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
      const rows = await Promise.all(
        warehouses.map(async (w) => {
          const data: any = (await api.get('/inventory/period-report', { params: { ...periodParams, warehouse_id: w.id, page:1, page_size:1 } })).data;
          const s = data.summary ?? {};
          const cats = data.totals_by_category ?? [];
          const makanan = cats.find((c:any)=>c.category==='Makanan');
          const minuman = cats.find((c:any)=>c.category==='Minuman');
          const lainnya = cats.find((c:any)=>c.category==='Lainnya');
          return { id: w.id, code: w.code, name: w.name, opening_value: s.opening_value ?? 0, in_value: s.in_value ?? 0, out_value: s.out_value ?? 0, closing_value: s.closing_value ?? 0, makanan:makanan?.closing_value??0, minuman:minuman?.closing_value??0, lainnya:lainnya?.closing_value??0 };
        })
      );
      return rows;
    },
    enabled: valid && section === "by-warehouse" && warehouses.length > 0,
  });

  const show = section === "valuation" ? periodQuery.isLoading : section === "by-warehouse" ? warehousesQuery.isLoading || byWarehouse.isLoading : (overall.isLoading || lowStock.isLoading);
  const categoryLabel = (c: string) => c === "Lainnya" ? "Lainnya (Material / Fuel / Other)" : c;
  const context = section === "low-stock" ? `Report: low-stock · As of: ${to || "Current"}` : `Report: ${section} · ${from} to ${to}`;
  const printDisabled = section !== "low-stock" && !valid;

  return (
    <DataWorkspace area="Inventory" className="inventory-print-report ">
    <InventoryReportHeading title={"Inventory Reports"} context={context} rows={section === "low-stock" ? lowStockItems.length : undefined} total={section === "low-stock" ? lowStockData.total_items : undefined}/>
      <PageHeader  actions={<InventoryPrintButton disabled={printDisabled} loadReport={() => (section === "low-stock" ? lowStockReport : section === "by-warehouse" ? warehouseMovementReport : inventoryPeriodValuationReport)({date_from:from,date_to:to,business_unit_id:Number(unit)||undefined}, section === "low-stock" ? `As of: ${to || "Current"}` : `${from} to ${to}`)}/>} title="Inventory Reports" description="Stock valuation and movement by category (Makanan/Minuman/Lainnya) with date range." />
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
          <div className="grid gap-3 md:grid-cols-3">
            {(periodData.totals_by_category ?? []).map((cat:any) => (
              <Card key={cat.category} className="p-4">
                <div className="flex items-center justify-between gap-2"><div className="font-semibold">{categoryLabel(cat.category)}</div><span className="text-xs text-slate-500">{num(cat.stock_lines)} lines</span></div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div><div className="text-slate-500">Opening</div><div className="font-medium tabular-nums">{money(cat.opening_value)}</div></div>
                  <div><div className="text-slate-500">In</div><div className="font-medium tabular-nums text-emerald-700">{money(cat.in_value)}</div></div>
                  <div><div className="text-slate-500">Out</div><div className="font-medium tabular-nums text-amber-700">{money(cat.out_value)}</div></div>
                  <div><div className="text-slate-500">Closing</div><div className="font-semibold tabular-nums">{money(cat.closing_value)}</div></div>
                </div>
              </Card>
            ))}
          </div>
          <Card className="workspace-data workspace-table-scroll p-0"><div className="border-b px-4 py-3 font-semibold">Movement by category ({from} to {to})</div>
            <table className="w-full text-sm"><thead><tr className="text-slate-500"><th className="px-4 py-2 text-left">Category</th><th className="px-4 py-2 text-right">Lines</th><th className="px-4 py-2 text-right">Opening</th><th className="px-4 py-2 text-right">In</th><th className="px-4 py-2 text-right">Out</th><th className="px-4 py-2 text-right">Closing</th></tr></thead>
              <tbody>{(periodData.totals_by_category ?? []).map((row:any) => <tr key={row.category} className="border-t"><td className="px-4 py-2 font-medium">{categoryLabel(row.category)}</td><td className="px-4 py-2 text-right">{num(row.stock_lines)}</td><td className="px-4 py-2 text-right">{money(row.opening_value)}</td><td className="px-4 py-2 text-right text-emerald-700">{money(row.in_value)}</td><td className="px-4 py-2 text-right text-amber-700">{money(row.out_value)}</td><td className="px-4 py-2 text-right font-semibold">{money(row.closing_value)}</td></tr>)}</tbody>
            </table>
          </Card>
        </div>
      ) : section === "by-warehouse" ? (
        <Card className="workspace-data workspace-table-scroll p-0">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b text-slate-500"><th className="px-4 py-3">Warehouse</th><th className="px-4 py-3 text-right">Opening</th><th className="px-4 py-3 text-right">In</th><th className="px-4 py-3 text-right">Out</th><th className="px-4 py-3 text-right">Closing</th><th className="px-4 py-3 text-right">Makanan</th><th className="px-4 py-3 text-right">Minuman</th><th className="px-4 py-3 text-right">Lainnya</th></tr></thead>
            <tbody>
              {(byWarehouse.data ?? []).map((row:any) => (
                <tr key={row.id} className="border-t">
                  <td className="px-4 py-3"><span className="font-semibold">{row.name}</span> <span className="text-slate-400">({row.code})</span></td>
                  <td className="px-4 py-3 text-right">{money(row.opening_value)}</td>
                  <td className="px-4 py-3 text-right text-emerald-700">{money(row.in_value)}</td>
                  <td className="px-4 py-3 text-right text-amber-700">{money(row.out_value)}</td>
                  <td className="px-4 py-3 text-right font-semibold">{money(row.closing_value)}</td>
                  <td className="px-4 py-3 text-right">{money(row.makanan)}</td>
                  <td className="px-4 py-3 text-right">{money(row.minuman)}</td>
                  <td className="px-4 py-3 text-right">{money(row.lainnya)}</td>
                </tr>
              ))}
            </tbody>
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
