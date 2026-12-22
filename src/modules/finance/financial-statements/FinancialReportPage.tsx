import { ExportButton } from "@/components/common/ReportActions";
import BalanceStatus from "./BalanceStatus";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import ModuleSummary from "@/components/common/ModuleSummary";
import ReportUnitButtons from "@/components/reports/ReportUnitButtons";
import { normalizeReportUnit, reportUnitKind } from "@/components/reports/unitScope";
import { useEffect, useRef, useState } from "react";
import { loadReportPreferences, saveReportPreferences } from "./reportState";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ListFilter, Settings2, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import type { DepartmentPerformance } from "./DepartmentPerformanceTable";
import type { DepartmentStatement } from "./DepartmentStatementTables";
import { type ReportStatistics } from "./ReportStatisticsTable";
import ProfitLossTable, { type ComparisonKey, type PresentationRow, type RelatedAccount } from "./ProfitLossTable";
import ReportPicker from "@/components/reports/ReportPicker";
import CoaMappingPanel from "@/components/reports/CoaMappingPanel";
import api from "@/api/client";
import PrintPreviewButton from "@/components/print/PrintPreviewButton";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import { FORM_UI } from "@/config/formUi";
import { formatMoney } from "@/utils/formatMoney";
import { apiErrorMessage } from "@/utils/apiError";
import { listBusinessUnits, listLocations, listDepartments } from "@/modules/admin/organization/api";
import useAuthStore from "@/store/auth";

export type Kind = "PROFIT_LOSS" | "BALANCE_SHEET";
export type Period = "MTD" | "YTD";
export type Amounts = { current: string; budget: string | null; last_month: string | null; last_year: string | null; variance: string | null; movement?: string };
export type Row = { account_code: string; account_name: string; account_ids: number[]; section: string; includes_unclosed_earnings?: boolean; periods: Record<Period, Amounts> };
export type EarningsEvidence = { account_id: number | null; account_name: string | null; opening_balance: string; posted_movement: string; unclosed_profit_loss: string; displayed_balance: string };
export type Report = { statistics?: ReportStatistics; executive_rows?: Row[]; summary?: Record<Period, Record<string, { earnings_reconciliation?: EarningsEvidence }>>; related_accounts?: RelatedAccount[]; presentation_rows?: PresentationRow[]; report_scope?: string; balance_control?: {difference: string; is_balanced: boolean}; department_reports?: DepartmentStatement[]; departments?: DepartmentPerformance[]; rows: Row[]; header_only: boolean; section_totals: Record<string, Record<Period, Amounts>>; budget_available: Record<Period, boolean>; comparison_available?: Record<Period, Partial<Record<keyof Amounts, boolean>>>; scope_labels?: Record<string, string>; scope: { location_id: number | null; business_unit_id: number | null; department_id: number | null }; periods: Record<Period, Record<string, string[]>> };
const money = (value: string | number | null | undefined) => value == null ? "—" : formatMoney(value);
const input = `${FORM_UI.controlBase} ${FORM_UI.density.compact.control}`;
const labels: Record<string, string> = { REVENUE: "Revenue", COST_OF_REVENUE: "Cost of Revenue", GOI: "Gross Operating Income", GOP: "Gross Operating Profit", NOP: "Net Operating Profit", EXPENSES: "Expenses", ASSETS: "Assets", LIABILITIES: "Liabilities", EQUITY: "Equity" };
const summaryLabels: Record<string, { label: string; note: string }> = {
  REVENUE: { label: "Revenue", note: "Operating revenue" },
  COST_OF_REVENUE: { label: "Cost of Revenue", note: "Direct cost of revenue" },
  GOI: { label: "Gross Operating Income", note: "GOI" },
  GOP: { label: "Gross Operating Profit", note: "GOP / GOL" },
  NOP: { label: "Net Operating Profit", note: "NOP" },
  ASSETS: { label: "Assets", note: "Total assets" },
  LIABILITIES: { label: "Liabilities", note: "Total liabilities" },
  EQUITY: { label: "Equity", note: "Total equity" },
};
const metrics = ["current", "budget", "last_month", "last_year", "variance"] as const;
const metricNames = ["Current", "Budget", "Last month", "Last year", "Variance"];
const initial = { as_of_date: new Date().toLocaleDateString("en-CA"), business_unit_id: "", location_id: "", department_id: "", budget_id: "", kap: false, include_zero: false, report_scope: "CONSOLIDATED" };
const comparisonNames: Record<Exclude<ComparisonKey, "all">, string> = { last_year: "last year", last_month: "last month", budget: "budget", none: "none" };
type ScreenComparison = Exclude<ComparisonKey, "all">;
const displayDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
};

export default function FinancialReportPage({ kind }: { kind: Kind }) {
  const isProfitLoss = kind === "PROFIT_LOSS";
  const user = useAuthStore(state => state.user);
  const canManage = useAuthStore(state => state.hasPermission("finance.manage"));
  const owner = String(user?.id ?? "anonymous");
  const [saved] = useState(() => loadReportPreferences(owner, kind, window.location.search, initial));
  const restoredFilters = kind === "BALANCE_SHEET" ? { ...saved.filters, include_zero: true, kap: false } : saved.filters;
  const [draft, setDraft] = useState(restoredFilters);
  const [filters, setFilters] = useState(restoredFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [mappingAccountId, setMappingAccountId] = useState<number | null>(null);
  const [mappingAccountLabel, setMappingAccountLabel] = useState<string | undefined>(undefined);
  const openMapping = (accountId?: number, label?: string) => { setMappingAccountId(accountId ?? null); setMappingAccountLabel(label); setMappingOpen(true); };
  const [period, setPeriod] = useState<Period>(saved.period);
  const [comparison, setComparison] = useState<ScreenComparison>("last_year");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  const view = "DETAIL" as const;
  useEffect(() => saveReportPreferences(owner, kind, { filters, period, view }), [owner, kind, filters, period, view]);
  useEffect(() => {
    if (!optionsOpen) return;
    const onPointer = (event: MouseEvent) => { if (!optionsRef.current?.contains(event.target as Node)) setOptionsOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOptionsOpen(false); };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [optionsOpen]);
  const units = useQuery({ queryKey: ["report-units"], queryFn: listBusinessUnits });
  const applied = units.data ? normalizeReportUnit(filters, units.data) : filters;
  useEffect(()=>{if(units.data){const next=normalizeReportUnit(filters,units.data);if(next.business_unit_id!==filters.business_unit_id||next.report_scope!==filters.report_scope){setFilters(next);setDraft(current=>({...current,business_unit_id:next.business_unit_id,report_scope:next.report_scope}));}}},[units.data,filters]);
  const params = Object.fromEntries(Object.entries({ ...applied, ...(kind === "BALANCE_SHEET" ? { detail: !filters.kap } : {}), report_type: kind, department_tables: false, report_scope: kind === "PROFIT_LOSS" ? applied.report_scope : "" }).filter(([, value]) => value !== ""));
  const report = useQuery({ queryKey: ["financial-report-comparison", kind, applied], queryFn: async () => (await api.get<Report>("/financial-reports/comparison", { params })).data, enabled:units.isSuccess });

  const locations = useQuery({ queryKey: ["report-locations", draft.business_unit_id], queryFn: () => listLocations({ is_active: true, business_unit_id: Number(draft.business_unit_id) || undefined }), enabled: showFilters });
  const departments = useQuery({ queryKey: ["report-departments", draft.business_unit_id, draft.location_id], queryFn: () => listDepartments({ is_active: true, business_unit_id: Number(draft.business_unit_id) || undefined, location_id: Number(draft.location_id) || undefined }), enabled: showFilters });
  const budgets = useQuery({ queryKey: ["report-budgets", draft.as_of_date.slice(0, 4)], queryFn: async () => (await api.get("/budgets", { params: { fiscal_year: draft.as_of_date.slice(0, 4), page_size: 500 } })).data, enabled: showFilters });
  const title = kind === "PROFIT_LOSS" ? "Profit & Loss" : "Balance Sheet";
  const data = report.data;
  const changeUnit = (id: string) => {
    const next = { ...filters, business_unit_id: id, report_scope: reportUnitKind(units.data?.find(unit => String(unit.id) === id)), location_id: "", department_id: "" };
    setFilters(next);
    setDraft(next);
  };
  useEffect(() => {
    const unit = units.data?.length === 1 ? units.data[0] : undefined;
    if (!isProfitLoss && unit && !filters.business_unit_id) {
      setFilters(current => ({ ...current, business_unit_id: String(unit.id), report_scope: reportUnitKind(unit), location_id: "", department_id: "" }));
      setDraft(current => ({ ...current, business_unit_id: String(unit.id), report_scope: reportUnitKind(unit), location_id: "", department_id: "" }));
    }
  }, [isProfitLoss, units.data, filters.business_unit_id]);
  const scopeNames = data ? Object.entries(data.scope).filter(([, value]) => value != null).map(([key]) => data.scope_labels?.[key]).filter(Boolean) : [];
  const scopeLabel = scopeNames.join(" · ") || "Consolidated";
  const periodRange = (() => {
    const dates = data?.periods?.[period]?.current;
    if (dates?.length === 2) return `${displayDate(dates[0])} – ${displayDate(dates[1])}`;
    if (period === "YTD") return `01 Jan ${filters.as_of_date.slice(0, 4)} – ${displayDate(filters.as_of_date)}`;
    return displayDate(filters.as_of_date);
  })();
  const exportReport = async () => {
    try {
      const response = await api.get("/financial-reports/comparison/export", { params, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a"); link.href = url; link.download = `${kind.toLowerCase()}${kind === "PROFIT_LOSS" ? `-${applied.report_scope.toLowerCase()}` : ""}-${filters.as_of_date}.xlsx`; link.click(); URL.revokeObjectURL(url);
    } catch { toast.error("Export could not be completed"); }
  };
  const ledgerLink = (row: Row) => {
    const query = new URLSearchParams({ date_from: `${filters.as_of_date.slice(0, 4)}-${period === "YTD" ? "01" : filters.as_of_date.slice(5, 7)}-01`, date_to: filters.as_of_date });
    if (row.account_ids.length === 1) query.set("account_id", String(row.account_ids[0]));
    else query.set("account_ids", row.account_ids.join(","));
    for (const name of ["location_id", "business_unit_id", "department_id"] as const) if (data?.scope[name]) query.set(name, String(data.scope[name]));
    return `/general-ledger?${query}`;
  };
  const totals = (section: string) => kind === "PROFIT_LOSS" && data?.presentation_rows?.some(row => row.key === section) ? data.presentation_rows.find(row => row.key === section)?.periods[period] : data?.section_totals[section]?.[period];
  const profit = data?.presentation_rows ? metrics.map(metric => data.presentation_rows?.find(row => row.key === "NOP")?.periods[period][metric] ?? null) : data ? metrics.map(metric => {
    const r = totals("REVENUE")?.[metric], c = totals("COST_OF_REVENUE")?.[metric], e = totals("EXPENSES")?.[metric];
    return r == null || c == null || e == null ? null : Number(r) - Number(c) - Number(e);
  }) : [];
  const allColumns = kind === "BALANCE_SHEET" ? [...metrics, "movement" as const] : [...metrics];
  const allHeadings = kind === "BALANCE_SHEET" ? [...metricNames, "Movement"] : metricNames;
  const columnHasData = (column: keyof Amounts) => {
    if (column === "current") return true;
    if (data?.comparison_available?.[period]?.[column] === false) return false;
    if ((data?.rows ?? []).some(row => row.periods?.[period]?.[column] != null)) return true;
    return Object.values(data?.section_totals ?? {}).some(section => section?.[period]?.[column] != null);
  };
  const visibleColumns = allColumns
    .map((column, index) => ({ column, heading: allHeadings[index], visible: kind === "BALANCE_SHEET" ? columnHasData(column) : true }))
    .filter(item => item.visible);
  const columns = visibleColumns.map(item => item.column);
  const headings = visibleColumns.map(item => item.heading);
  const summaryMetrics = (kind === "PROFIT_LOSS" ? ["REVENUE", "COST_OF_REVENUE", "GOI", "GOP", "NOP"] : ["ASSETS", "LIABILITIES", "EQUITY"])
    .flatMap(section => {
      const presentationRow = kind === "PROFIT_LOSS" ? data?.presentation_rows?.find(row => row.key === section && row.kind !== "detail") : undefined;
      if (kind === "PROFIT_LOSS" && data?.presentation_rows && !presentationRow) return [];
      return [{
        label: presentationRow?.label ?? summaryLabels[section].label,
        note: summaryLabels[section].note,
        value: money(totals(section)?.current),
      }];
    })
    .filter(metric => metric.value !== "—");
  const table = (sections: string[]) => <div className="workspace-report-table"><table className="w-full text-xs whitespace-nowrap"><thead className="bg-slate-100"><tr><th className="px-2 py-1.5 text-left">Account</th>{headings.map((name, index) => <th title={data?.comparison_available?.[period][columns[index]] === false ? "Comparison data unavailable for this year and scope" : data?.periods[period][columns[index]]?.join(" to ")} key={name} className="px-2 py-1.5 text-right">{name}</th>)}</tr></thead><tbody>
    {sections.map(section => <ReportSection key={section} section={section} rows={data?.rows?.filter(row => row.section === section) ?? []} totals={totals(section)} period={period} ledgerLink={ledgerLink} columns={columns} onMapAccount={canManage ? openMapping : undefined} />)}
    {kind === "BALANCE_SHEET" && sections.includes("LIABILITIES") && <tr className="report-total-row border-t-2 bg-slate-100 font-bold"><td className="px-2 py-2">Liabilities + Equity</td>{columns.map(metric => {
      const l = totals("LIABILITIES")?.[metric], e = totals("EQUITY")?.[metric];
      return <td key={metric} className="px-2 py-2 text-right tabular-nums">{money(l == null || e == null ? null : Number(l) + Number(e))}</td>;
    })}</tr>}
    {kind === "PROFIT_LOSS" && <tr className="report-total-row border-t-2 bg-slate-100 font-bold"><td className="px-2 py-2">Net Profit / (Loss)</td>{profit.map((value, index) => <td key={metrics[index]} className={`px-2 py-2 text-right tabular-nums ${value != null && Number(value) < 0 ? "text-red-600" : ""}`}>{money(value)}</td>)}</tr>}
  </tbody></table></div>;

  const printButton = kind === "BALANCE_SHEET"
    ? <PrintPreviewButton src="/balance-sheet/print" title="Balance Sheet" ariaLabel="Print balance sheet" layouts={(["KAP", "DETAIL"] as const).map(layout => ({label: layout === "KAP" ? "KAP summary" : "Detail", title: `Balance Sheet — ${layout}`, src: `/balance-sheet/print?${new URLSearchParams(Object.fromEntries(Object.entries({...params, kap:layout === "KAP", detail:layout === "DETAIL"}).map(([key,value])=>[key,String(value)])))}`}))} />
    : <PrintPreviewButton src={`/profit-loss/print?${new URLSearchParams(Object.fromEntries(Object.entries(params).map(([key,value])=>[key,String(value)])))}`} title={title} ariaLabel="Print profit and loss" label="Print" />;

  return <DataWorkspace area="Reports" className={isProfitLoss ? "print-document pl-report-workspace" : "print-document balance-sheet-workspace"} defaultDensity={isProfitLoss ? "compact" : "dense"}>
    <PageHeader title={title} className={isProfitLoss ? undefined : "compact-report-header"} description={isProfitLoss ? `${periodRange} · ${scopeLabel} · Rupiah (IDR)` : undefined} inlineControls={!isProfitLoss && <>
      {units.isError ? <span role="alert" className="text-xs text-red-700">Business units could not be loaded.</span> :
        <select data-form-control className="report-header-control" aria-label="Business unit" value={applied.business_unit_id}
          disabled={units.isLoading} onChange={event => changeUnit(event.target.value)}>
          {units.data?.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
          {(!units.data || units.data.length !== 1 || !applied.business_unit_id) && <option value="">Consolidated</option>}
        </select>}
      <label className="report-as-of">As of <input data-form-control className="report-header-control" type="date" aria-label="As-of date" value={filters.as_of_date} onChange={event => {
        const value = event.target.value;
        if (!value) return;
        setFilters(current => ({ ...current, as_of_date: value }));
        setDraft(current => ({ ...current, as_of_date: value }));
      }} /></label>
      <select data-form-control className="report-header-control" aria-label="Period basis" value={period} onChange={event => setPeriod(event.target.value as Period)}>
        <option>MTD</option><option>YTD</option>
      </select>
    </>} actions={<div className="flex flex-wrap items-center gap-1 print:hidden">
      <ReportPicker />
      {isProfitLoss ? <>
        <div className="pl-options-wrap" ref={optionsRef}>
          <Button variant="outline" size="sm" title="Report options" aria-label="Report options" aria-expanded={optionsOpen} aria-haspopup="menu" onClick={() => setOptionsOpen(!optionsOpen)}><Settings2 size={15} /><span>Options</span><ChevronDown size={13} /></Button>
          {optionsOpen && <div className="pl-options-menu" role="menu" aria-label="Report options">
            <button type="button" role="menuitem" aria-label="Report filters" onClick={() => { setShowFilters(!showFilters); setOptionsOpen(false); }}><ListFilter size={14} /><span>Report filters</span></button>
            {canManage && <button type="button" role="menuitem" aria-label="COA Mapping" onClick={() => { setOptionsOpen(false); openMapping(); }}><ShieldCheck size={14} /><span>COA Mapping</span></button>}
            {canManage && <Link role="menuitem" to="/finance-setup/reports?layout=PROFIT_LOSS" onClick={() => setOptionsOpen(false)}><Settings2 size={14} /><span>Report layout</span></Link>}
            {canManage && <Link role="menuitem" to="/finance-setup/reports" onClick={() => setOptionsOpen(false)}><Settings2 size={14} /><span>Report setup</span></Link>}
          </div>}
        </div>
        {printButton}
        <ExportButton scope="filtered" format="excel" variant="primary" disabled={!data} onClick={exportReport} label="Export Excel" />
      </> : <>
        <Button variant="outline" size="sm" title="Filters" aria-label="Report filters" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}><ListFilter size={15} /><span>Filters</span></Button>
        {canManage && <Button variant="outline" size="sm" title="COA Mapping" aria-label="COA Mapping" onClick={() => openMapping()}><ShieldCheck size={14} /><span>COA Mapping</span></Button>}
        {canManage && <Link to="/finance-setup/reports" className="inline-flex h-8 items-center rounded border px-2" title="Report setup" aria-label="Report setup"><Settings2 size={15} /></Link>}
        <ExportButton scope="filtered" format="excel" disabled={!data} onClick={exportReport} label="Excel" />
        {printButton}
      </>}
    </div>} />
    {showFilters && <Card className="p-2 print:hidden"><form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setFilters({ ...draft }); setShowFilters(false); }}>
      <label className="grid text-xs">As of<input className={input} type="date" required value={draft.as_of_date} onChange={event => setDraft({ ...draft, as_of_date: event.target.value })} /></label>
      <label className="grid text-xs">Location<select className={input} value={draft.location_id} onChange={event => setDraft({ ...draft, location_id: event.target.value, department_id: "" })}><option value="">{locations.data?.length === 1 ? locations.data[0].name : "Consolidated"}</option>{locations.data?.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
      <label className="grid text-xs">Department<select className={input} value={draft.department_id} onChange={event => setDraft({ ...draft, department_id: event.target.value })}><option value="">All departments</option>{departments.data?.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
      <label className="grid text-xs">Budget<select className={input} value={draft.budget_id} onChange={event => setDraft({ ...draft, budget_id: event.target.value })}><option value="">Approved budgets</option>{budgets.data?.items?.filter((budget: { status: string }) => ["APPROVED", "LOCKED"].includes(budget.status)).map((budget: { id: number; name: string }) => <option key={budget.id} value={budget.id}>{budget.name}</option>)}</select></label>
      <label className="flex h-8 items-center gap-1 text-xs"><input type="checkbox" checked={draft.kap} onChange={event => setDraft({ ...draft, kap: event.target.checked })} />KAP headers</label>
      <label className="flex h-8 items-center gap-1 text-xs"><input type="checkbox" checked={draft.include_zero} onChange={event => setDraft({ ...draft, include_zero: event.target.checked })} />Zero values</label>
      <Button size="sm" type="submit">Apply</Button>
    </form></Card>}
    {isProfitLoss ? <div className="pl-report-toolbar print:hidden">
      <label className="pl-control-field"><span className="pl-control-label">Period</span><input className="pl-control-input" type="date" required value={draft.as_of_date} aria-label="Report period end" onChange={event => { const value = event.target.value; if (!value) return; setDraft(current => ({ ...current, as_of_date: value })); setFilters(current => ({ ...current, as_of_date: value })); }} /></label>
      <div className="pl-control-field"><span className="pl-control-label">View</span><div className="pl-segmented" role="group" aria-label="Report period basis">{(["MTD", "YTD"] as const).map(value => <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}>{value}</button>)}</div></div>
      <label className="pl-control-field"><span className="pl-control-label">Compare</span><select className="pl-control-input" aria-label="Compare against" value={comparison} onChange={event => setComparison(event.target.value as ScreenComparison)}>
        <option value="last_year">Last year</option>
        <option value="last_month">Last month</option>
        <option value="budget">Budget</option>
        <option value="none">None</option>
      </select></label>
      <div className="pl-control-field"><span className="pl-control-label">Scope</span><ReportUnitButtons value={applied.business_unit_id} onChange={changeUnit} /></div>
      <span className="workspace-scope-label">{scopeLabel} · Rupiah (IDR)</span>
    </div> : null}
    {!isProfitLoss && (applied.location_id || applied.department_id) && <p className="balance-sheet-scope print:hidden">{scopeLabel}</p>}
    {report.isLoading ? <Loading message="Loading report…" /> : report.isError ? <div role="alert" className="rounded border border-red-200 p-3 text-sm text-red-700">{apiErrorMessage(report.error, "Report could not be loaded")}</div> : !data ? <Empty title="Report unavailable" description="Adjust the filters or run the report again." /> : isProfitLoss ? <>
      <div className="pl-statement-shell">
        <article className="pl-statement-sheet" aria-label="Profit and loss statement">
          <header className="pl-sheet-header">
            <div>
              <p className="pl-sheet-company">PT. Mutiara Merdeka Hotel</p>
              <h2 className="pl-sheet-title">Profit &amp; Loss</h2>
              <p className="pl-sheet-subtitle">{periodRange} · {scopeLabel} · Rupiah (IDR)</p>
            </div>
            <div className="pl-sheet-meta">
              <div>{period === "YTD" ? "Year to date" : "Month to date"}</div>
              <div>{comparison === "none" ? "No comparative" : `Compared with ${comparisonNames[comparison]}`}</div>
            </div>
          </header>
          {summaryMetrics.length > 0 && <ModuleSummary metrics={summaryMetrics} className="pl-summary" />}
          {(data.rows?.length ?? 0) === 0 && (data.presentation_rows?.length ?? 0) === 0 ? <Empty title="No report lines" description="No posted balances match these filters." /> : <>
            <ProfitLossTable data={data} periods={[period]} asOf={filters.as_of_date} comparison={comparison} onMapAccount={canManage ? (account) => openMapping(account.account_id, `${account.account_code} — ${account.account_name}`) : undefined} />
            <footer className="pl-sheet-footer">
              <span>Source: General Ledger · Posted entries only</span>
              <span>{scopeLabel} · Rupiah (IDR)</span>
            </footer>
          </>}
        </article>
        <p className="report-scroll-hint sm:hidden print:hidden">Scroll sideways to see all columns →</p>
      </div>
    </> : <>
      <div className="flex flex-wrap items-stretch gap-1">
        <div className="min-w-0 flex-1"><ModuleSummary metrics={summaryMetrics} /></div>
        <div className="flex items-center rounded border border-slate-200 bg-white px-2"><BalanceStatus control={data.balance_control} /></div>
      </div>
      {(data.rows?.length ?? 0) === 0 && (data.presentation_rows?.length ?? 0) === 0 ? <Empty title="No report lines" description="No posted balances match these filters." /> : <div className="workspace-report-grid">{table(["ASSETS"])}{table(["LIABILITIES", "EQUITY"])}</div>}
      <div className="hidden print:block text-xs">{user?.full_name || user?.username} · {new Date().toLocaleString()}</div>
    </>}
    <CoaMappingPanel open={mappingOpen} onClose={() => setMappingOpen(false)} mode="classification" kind={kind} selectedAccountId={mappingAccountId} selectedAccountLabel={mappingAccountLabel} canManage={canManage} />
  </DataWorkspace>;
}

function ReportSection({ section, rows, totals, period, ledgerLink, columns, onMapAccount }: { section: string; rows: Row[]; totals?: Amounts; period: Period; ledgerLink: (row: Row) => string; columns: (keyof Amounts)[]; onMapAccount?: (accountId: number, label: string) => void }) {
  return <><tr className="report-section-row border-y bg-slate-50 font-semibold"><td className="px-2 py-1.5">{labels[section]}</td>{columns.map(metric => <td key={metric} className="px-2 py-1.5 text-right tabular-nums">{money(totals?.[metric])}</td>)}</tr>
    {rows.map(row => <tr key={`${row.account_code}-${row.account_name}`} className="border-b hover:bg-emerald-50/40"><td className="max-w-[22rem] truncate px-2 py-1" title={row.account_name}>{row.account_ids.length > 0 ? <Link className="text-emerald-700 hover:underline" to={ledgerLink(row)}>{row.account_name}</Link> : <span>{row.account_name}</span>}{onMapAccount && row.account_ids[0] != null && <button type="button" className="ml-1.5 text-[10px] font-medium text-slate-500 underline decoration-dotted hover:text-emerald-700" title={`COA Mapping for ${row.account_name}`} aria-label={`COA Mapping for ${row.account_name}`} onClick={() => onMapAccount(row.account_ids[0], `${row.account_code} — ${row.account_name}`)}>Map</button>}</td>{columns.map(metric => <td key={metric} className={`px-2 py-1 text-right tabular-nums ${Number(row.periods[period][metric]) < 0 ? "text-red-600" : ""}`}>{money(row.periods[period][metric])}</td>)}</tr>)}</>;
}
