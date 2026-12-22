import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { toast } from "sonner";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import ModuleSummary from "@/components/common/ModuleSummary";
import PageHeader from "@/components/common/PageHeader";
import { ExportButton } from "@/components/common/ReportActions";
import ReportUnitPicker from "@/components/reports/ReportUnitPicker";
import ReportPicker from "@/components/reports/ReportPicker";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Loading from "@/components/ui/Loading";
import SearchableSelect from "@/components/form/SearchableSelect";
import { listLocations } from "@/modules/admin/organization/api";
import { getCashStatement } from "./api";
import { excelDate, numberOrBlank, writeExcelWorkbook } from "@/utils/excelWorkbook";
import { formatMoney } from "@/utils/formatMoney";

type CashFlowItem = { transaction_group: string; inflow: number | string; outflow: number | string; net: number | string };
type CashFlowSection = { items?: CashFlowItem[]; net?: number | string };
type CashStatement = Record<string, CashFlowSection | number | string | undefined> & {
  opening_cash?: number | string;
  net_change_in_cash?: number | string;
  closing_cash?: number | string;
  unclassified_transactions?: number;
};

const SECTIONS = ["operating", "investing", "financing", "unclassified"] as const;
const money = (value: unknown) => formatMoney(value);
const sectionLabel = (section: (typeof SECTIONS)[number]) => `${section.charAt(0).toUpperCase()}${section.slice(1)}`;

export default function CashFlowStatementPage() {
  const [filters, setFilters] = useState({
    date_from: "",
    date_to: "",
    location_id: undefined as number | undefined,
    business_unit_id: undefined as number | undefined,
  });
  const [exporting, setExporting] = useState(false);
  const locations = useQuery({
    queryKey: ["cf-statement-filter-locations", filters.business_unit_id],
    queryFn: () => listLocations({ is_active: true, business_unit_id: filters.business_unit_id }),
  });
  const query = useQuery({ queryKey: ["cash-statement", filters], queryFn: () => getCashStatement(filters) });
  const data = (query.data ?? {}) as CashStatement;

  const exportExcel = async () => {
    setExporting(true);
    try {
      const summaryRows: (string | number | Date | null)[][] = [
        ["Date from", excelDate(filters.date_from), filters.date_from || "Beginning"],
        ["Date to", excelDate(filters.date_to), filters.date_to || "Current"],
        ["Opening Cash", numberOrBlank(data.opening_cash), null],
        ["Net Change in Cash", numberOrBlank(data.net_change_in_cash), null],
        ["Closing Cash", numberOrBlank(data.closing_cash), null],
      ];
      const format = { 1: "#,##0.00" };
      const sheets = [
        {
          name: "Cash Flow Summary",
          headers: ["Metric", "Value", "Basis"],
          rows: summaryRows,
          widths: [24, 18, 18],
          formats: format,
        },
        ...SECTIONS.map((section) => {
          const payload = (data[section] ?? {}) as CashFlowSection;
          const rows = (payload.items ?? []).map((row) => [
            row.transaction_group,
            numberOrBlank(row.inflow) ?? 0,
            numberOrBlank(row.outflow) ?? 0,
            numberOrBlank(row.net) ?? 0,
          ]);
          return {
            name: `${section.charAt(0).toUpperCase()}${section.slice(1)}`,
            headers: ["Transaction Group", "Inflow", "Outflow", "Net"],
            rows,
            totals: [["Net " + section, null, null, numberOrBlank(payload.net) ?? 0]],
            widths: [38, 18, 18, 18],
            formats: { 1: "#,##0.00", 2: "#,##0.00", 3: "#,##0.00" },
          };
        }),
      ];
      writeExcelWorkbook("cash-flow-statement", sheets);
    } catch {
      toast.error("Cash Flow Excel export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <DataWorkspace area="Reports" className="data-first">
      <PageHeader
        title="Cash Flow Statement" inlineControls={<ReportUnitPicker value={filters.business_unit_id ? String(filters.business_unit_id) : ""} onChange={(id) => setFilters({ ...filters, business_unit_id: Number(id) || undefined, location_id: undefined })} />}
        description="Direct method · posted cash transactions · IDR"
        actions={<>
          <ReportPicker />
          <ExportButton scope="filtered" format="excel" label="Excel" disabled={!query.data || exporting} loading={exporting} onClick={exportExcel} />
          <Button variant="outline" size="sm" onClick={() => window.print()}><Printer size={14} /> Print</Button>
        </>}
      />
      <div className="df-toolbar cash-flow-toolbar print:hidden" aria-label="Cash flow toolbar">
        <label className="flex items-center gap-1 text-[11px] text-slate-600">From<input type="date" aria-label="Date from" className="df-field" value={filters.date_from} onChange={(event) => setFilters({ ...filters, date_from: event.target.value })} /></label>
        <label className="flex items-center gap-1 text-[11px] text-slate-600">To<input type="date" aria-label="Date to" className="df-field" value={filters.date_to} onChange={(event) => setFilters({ ...filters, date_to: event.target.value })} /></label>
        <div className="min-w-[220px]">
          <SearchableSelect label="Location" value={filters.location_id} disabled={locations.isLoading} placeholder={locations.isLoading ? "Loading locations..." : "Type location code or name..."} options={(locations.data ?? []).map((item: any) => ({ id: item.id, label: `${item.code} — ${item.name}`, keywords: [item.code ?? "", item.name ?? ""] }))} onChange={(id) => setFilters({ ...filters, location_id: id })} />
        </div>
      </div>
      {Number(data.unclassified_transactions) > 0 && <div role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">Some cash transactions are unclassified and require review.</div>}
      {query.isLoading ? <Loading message="Loading cash flow statement…" /> : query.isError ? <div role="alert" className="rounded border border-red-200 p-3 text-sm text-red-700">Cash flow statement could not be loaded.</div> : (
        <>
          <ModuleSummary metrics={[
            { label: "Opening Cash", value: money(data.opening_cash), note: "Cash at the start of the selected period" },
            { label: "Net Change", value: money(data.net_change_in_cash), note: "Inflows less outflows for the selected period" },
            { label: "Closing Cash", value: money(data.closing_cash), note: "Cash at the end of the selected period" },
          ]} />
          <div className="workspace-report-grid cash-flow-grid">
            {SECTIONS.map((section) => {
              const payload = (data[section] ?? {}) as CashFlowSection;
              return (
                <Card key={section} className="workspace-data workspace-table-scroll cash-flow-card p-0">
                  <h2 className="cash-flow-heading">{sectionLabel(section)} Activities</h2>
                  <table className="table-grid w-full text-left text-xs">
                    <thead><tr><th>Transaction Group</th><th className="text-right">Inflow</th><th className="text-right">Outflow</th><th className="text-right">Net</th></tr></thead>
                    <tbody>
                      {(payload.items ?? []).map((row) => (
                        <tr key={row.transaction_group}>
                          <td>{row.transaction_group}</td>
                          <td className="text-right tabular-nums">{money(row.inflow)}</td>
                          <td className="text-right tabular-nums">{money(row.outflow)}</td>
                          <td className="text-right tabular-nums">{money(row.net)}</td>
                        </tr>
                      ))}
                      {!(payload.items ?? []).length && <tr><td colSpan={4} className="text-center text-slate-500">No transactions</td></tr>}
                    </tbody>
                    <tfoot><tr className="font-semibold"><td>Net {sectionLabel(section)}</td><td /><td /><td className="text-right tabular-nums">{money(payload.net)}</td></tr></tfoot>
                  </table>
                </Card>
              );
            })}
          </div>
        </>
      )}
    </DataWorkspace>
  );
}
