import DataWorkspace from "@/components/workspace/DataWorkspace";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { todayLocal } from "@/utils/dateConstraints";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, ChevronRight, RotateCw, Search, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { ExportButton } from "@/components/common/ReportActions";
import ModuleSummary, { type SummaryMetric } from "@/components/common/ModuleSummary";
import PageHeader from "@/components/common/PageHeader";
import ReportPicker from "@/components/reports/ReportPicker";
import CoaMappingPanel from "@/components/reports/CoaMappingPanel";
import useAuthStore from "@/store/auth";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import PrintPreviewButton from "@/components/print/PrintPreviewButton";
import Card from "@/components/ui/Card";
import Dialog, { DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Table, TBody, TD, TH, THead, TR, TableCellStack } from "@/components/ui/Table";
import { apiErrorMessage } from "@/utils/apiError";
import { formatMoney } from "@/utils/formatMoney";
import SearchableSelect from "@/components/form/SearchableSelect";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { listBusinessUnits, listDepartments, listLocations } from "@/modules/admin/organization/api";
import { useSuppliers } from "@/modules/master/suppliers/hooks/useSuppliers";
import { getAccountSummary, getLedgerPrint, listLedger, type LedgerAmount, type LedgerEntry, type LedgerPrintAccount } from "./api";
import { downloadGeneralLedgerReport } from "./export";
import { sourceDocumentPath } from "@/modules/finance/journals/sourceDocument";
import LedgerAccountPicker from "./LedgerAccountPicker";
import LedgerJournalPanel, { type JournalSelection } from "./LedgerJournalPanel";
import "./generalLedger.css";

const amount = (value: LedgerAmount) => value == null ? "—" : formatMoney(value);
const movementAmount = (value: LedgerAmount) => value != null && Number(value) === 0 ? "—" : amount(value);
type WorksheetRow = Omit<LedgerEntry, "id" | "journal_id"> & Partial<Pick<LedgerEntry, "id" | "journal_id">>;

type GroupItem =
  | { kind: "group" | "opening" | "total"; group: LedgerPrintAccount }
  | { kind: "row"; row: WorksheetRow };

const SKELETON_WIDTHS = ["w-16", "w-24", "w-32", "w-40", "w-24", "w-20", "w-20", "w-20", "w-24"];

function GlTableSkeleton({ columnCount }: { columnCount: number }) {
  return <>{SKELETON_WIDTHS.slice(0, 8).map((_, rowIndex) => <TR key={`gl-skeleton-${rowIndex}`} className="gl-skeleton-row">
    {SKELETON_WIDTHS.slice(0, columnCount).map((width, cellIndex) => <TD key={cellIndex}>
      <span className={`block h-3 animate-pulse rounded bg-slate-200 ${width}`} />
    </TD>)}
  </TR>)}</>;
}

const glToday = todayLocal();
const glMonthStart = `${glToday.slice(0, 7)}-01`;

export default function GeneralLedgerPage() {
  const canManage = useAuthStore(state => state.hasPermission("finance.manage"));
  const [mappingOpen, setMappingOpen] = useState(false);
  const [searchParams] = useSearchParams();
  const [initialState] = useState(() => {
    let saved: { filters?: Record<string, string>; page?: number; pageSize?: number } | null = null;
    try { saved = JSON.parse(window.sessionStorage.getItem("gl-workspace-filters") ?? "null"); } catch { /* storage unavailable */ }
    const hasUrl = searchParams.toString().length > 0;
    const defaults = { account_ids: searchParams.get("account_ids") || "", search: searchParams.get("search") || "", search_type: searchParams.get("search_type") || "ALL", account_id: searchParams.get("account_id") || "", account_from_id: searchParams.get("account_from_id") || "", account_to_id: searchParams.get("account_to_id") || "", date_from: searchParams.get("date_from") ?? glMonthStart, date_to: searchParams.get("date_to") ?? glToday, reference_type: searchParams.get("reference_type") || "", supplier_id: searchParams.get("supplier_id") || "", department_id: searchParams.get("department_id") || "", location_id: searchParams.get("location_id") || "", business_unit_id: searchParams.get("business_unit_id") || "" };
    const localPageSize = Number(window.localStorage.getItem("ledger-page-size")) === 100 ? 100 : 50;
    return {
      filters: hasUrl ? defaults : { ...defaults, ...(saved?.filters ?? {}) },
      page: hasUrl ? 1 : Math.max(1, Number(saved?.page) || 1),
      pageSize: hasUrl ? localPageSize : ([50, 100, 200].includes(Number(saved?.pageSize)) ? Number(saved?.pageSize) : localPageSize),
    };
  });
  const [page, setPage] = useState(initialState.page);
  const [pageSize, setPageSize] = useState(initialState.pageSize);
  const [showFilters, setShowFilters] = useState(false);
  const [showDisplayTools, setShowDisplayTools] = useState(false);
  const [denseRows, setDenseRows] = useState(() => window.localStorage.getItem("gl-row-density") !== "comfortable");
  const [groupByAccount, setGroupByAccount] = useState(true);
  const [collapsedAccounts, setCollapsedAccounts] = useState<number[]>([]);
  const [filters, setFilters] = useState(initialState.filters);
  const [journalSelection, setJournalSelection] = useState<JournalSelection | null>(null);
  const journalTrigger = useRef<HTMLAnchorElement | null>(null);
  const ledgerHeading = useRef<HTMLHeadingElement>(null);
  const singleAccount = Boolean(filters.account_id);
  const columnCount = singleAccount ? 8 : 9;
  const leadingColumns = columnCount - 4;
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const params = Object.fromEntries(Object.entries({ ...filters, page, page_size: pageSize }).filter(([, value]) => value !== ""));
  const ledger = useQuery({ queryKey: ["general-ledger", params], queryFn: () => listLedger(params), enabled: !groupByAccount });
  const businessUnits = useQuery({ queryKey: ["report-units"], queryFn: listBusinessUnits });
  const locations = useQuery({ queryKey: ["ledger-filter-locations", filters.business_unit_id], queryFn: () => listLocations({ is_active: true, business_unit_id:Number(filters.business_unit_id)||undefined }) });
  const departments = useQuery({ queryKey: ["ledger-filter-departments", filters.business_unit_id], queryFn: () => listDepartments({ is_active: true, business_unit_id: Number(filters.business_unit_id) || undefined }) });
  const suppliers = useSuppliers("", 100, showFilters);
  const accounts = useQuery({ queryKey: ["ledger-accounts", "all"], queryFn: () => getAllAccountLookup() });
  const summary = useQuery({ queryKey: ["ledger-summary", filters.account_id, filters.date_from, filters.date_to, filters.business_unit_id, filters.location_id, filters.department_id], queryFn: () => getAccountSummary(Number(filters.account_id), { business_unit_id:Number(filters.business_unit_id)||undefined, location_id:Number(filters.location_id)||undefined, department_id:Number(filters.department_id)||undefined, date_from: filters.date_from || undefined, date_to: filters.date_to || undefined }), enabled: !!filters.account_id });
  const change = (key: keyof typeof filters, value: string) => {
    setFilters(current => ({ ...current, [key]: value }));
    setPage(1);
  };
  const chooseAccount = (id: string) => {
    setFilters(current => ({ ...current, account_id: id, account_ids: "", account_from_id: "", account_to_id: "" }));
    setCollapsedAccounts([]);
    setPage(1);
  };
  useEffect(() => {
    const units = businessUnits.data;
    if (units?.length === 1 && !filters.business_unit_id) {
      setFilters(current => ({ ...current, business_unit_id: String(units[0].id), location_id: "", department_id: "" }));
    }
  }, [businessUnits.data, filters.business_unit_id]);
  useEffect(() => window.localStorage.setItem("ledger-page-size", String(pageSize)), [pageSize]);
  useEffect(() => window.localStorage.setItem("gl-row-density", denseRows ? "dense" : "comfortable"), [denseRows]);
  useEffect(() => {
    try { window.sessionStorage.setItem("gl-workspace-filters", JSON.stringify({ filters, page, pageSize })); } catch { /* storage unavailable */ }
  }, [filters, page, pageSize]);
  const input = "h-9 rounded border border-slate-300 bg-white px-2 text-[13px] leading-5";
  const activeAdvancedFilters = (["search_type","account_id","account_ids","account_from_id","account_to_id","reference_type","supplier_id","department_id","location_id"] as const).filter(key => filters[key] && (key !== "search_type" || filters[key] !== "ALL")).length;
  const lookupLabel = (rows: { id: number; code?: string; name?: string; account_code?: string; account_name?: string }[] | undefined, id: string, fallback: string) => {
    const match = rows?.find(row => String(row.id) === id);
    return match ? `${match.code ?? match.account_code ?? ""} — ${match.name ?? match.account_name ?? ""}`.replace(/^ — /, "") : fallback;
  };
  const selectedAccount = accounts.data?.find(account => String(account.id) === filters.account_id);
  const activeChips: { key: keyof typeof filters; label: string; value: string }[] = ([
    { key: "search", label: "Search", value: filters.search },
    { key: "account_id", label: "Account", value: filters.account_id ? lookupLabel(accounts.data, filters.account_id, `Account #${filters.account_id}`) : "" },
    { key: "account_ids", label: "Accounts", value: filters.account_ids },
    { key: "account_from_id", label: "From account", value: filters.account_from_id ? lookupLabel(accounts.data, filters.account_from_id, `Account #${filters.account_from_id}`) : "" },
    { key: "account_to_id", label: "To account", value: filters.account_to_id ? lookupLabel(accounts.data, filters.account_to_id, `Account #${filters.account_to_id}`) : "" },
    { key: "reference_type", label: "Document", value: filters.reference_type },
    { key: "supplier_id", label: "Supplier", value: filters.supplier_id ? lookupLabel(suppliers.data, filters.supplier_id, `Supplier #${filters.supplier_id}`) : "" },
    { key: "department_id", label: "Department", value: filters.department_id ? lookupLabel(departments.data, filters.department_id, `Department #${filters.department_id}`) : "" },
    { key: "location_id", label: "Location", value: filters.location_id ? lookupLabel(locations.data, filters.location_id, `Location #${filters.location_id}`) : "" },
  ] as const).filter(chip => Boolean(chip.value));
  const clearAllChips = () => {
    setFilters(current => ({ ...current, search: "", account_id: "", account_ids: "", account_from_id: "", account_to_id: "", reference_type: "", supplier_id: "", department_id: "", location_id: "" }));
    setPage(1);
  };

  const printParams = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""));
  // Grouped view needs every entry for each account, not one globally paginated slice.
  // The report endpoint already returns the complete account-grouped ledger with
  // matching opening/movement/closing values, so reuse it instead of grouping a page.
  const groupedReport = useQuery({
    queryKey: ["general-ledger-grouped", printParams],
    queryFn: () => getLedgerPrint(printParams),
    enabled: groupByAccount,
    staleTime: 0,
  });
  const printQuery = new URLSearchParams(printParams as Record<string, string>).toString();
  const printSrc = `/general-ledger/print${printQuery ? `?${printQuery}` : ""}`;

  const handleExport = async () => {
    setExportError(null);
    setExporting(true);
    try {
      await downloadGeneralLedgerReport(printParams, "general-ledger");
    } catch (error: any) {
      setExportError(error?.response?.data?.detail || "Unable to export the general ledger");
    } finally {
      setExporting(false);
    }
  };
  const activeLoading = groupByAccount ? groupedReport.isLoading : ledger.isLoading;
  const activeError = groupByAccount ? groupedReport.isError : ledger.isError;
  const activeRefetch = groupByAccount ? groupedReport.refetch : ledger.refetch;
  const accountGroups = groupByAccount ? groupedReport.data?.accounts : undefined;
  const selectedGroup = accountGroups?.find(group => String(group.account_id) === filters.account_id);
  const accountPeriod = selectedGroup ?? summary.data;
  const balanceIsFiltered = Boolean(filters.search || filters.reference_type || filters.supplier_id);
  const scoped = Boolean(singleAccount || filters.account_ids || filters.account_from_id || filters.account_to_id ||
    filters.business_unit_id || filters.department_id || filters.location_id || balanceIsFiltered);
  const totals = groupByAccount ? groupedReport.data?.control : ledger.data?.summary;
  const difference = totals?.total_debit != null && totals.total_credit != null
    ? Number((Number(totals.total_debit) - Number(totals.total_credit)).toFixed(2))
    : null;
  const activeTotalItems = groupByAccount
    ? accountGroups?.reduce((count, group) => count + (group.rows?.length ?? 0), 0) ?? 0
    : ledger.data?.total_items ?? 0;
  const summaryMetrics: SummaryMetric[] = [
    { label: "Entries", value: activeLoading || activeError ? "—" : activeTotalItems },
    { label: balanceIsFiltered ? "Matching debit" : "Debit", value: amount(totals?.total_debit) },
    { label: balanceIsFiltered ? "Matching credit" : "Credit", value: amount(totals?.total_credit) },
    { label: "Difference", value: amount(difference) },
  ];
  const accountMetrics = [
    ["Opening balance", accountPeriod?.opening_balance],
    ["Period debit", accountPeriod?.total_debit],
    ["Period credit", accountPeriod?.total_credit],
    ["Closing balance", accountPeriod?.closing_balance],
  ] as const;

  // Windowing keeps the full, correct grouped dataset in memory without mounting
  // ~19,000 table rows at once — that render cost was the main load-time spike.
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const worksheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = worksheet.current?.querySelector<HTMLElement>(".gl-ledger-viewport");
    const head = viewport?.querySelector("thead");
    setScrollEl(viewport ?? null);
    if (!head) return;
    const measure = () => setScrollMargin(head.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);
  const groupedItems = useMemo<GroupItem[]>(() => {
    const items: GroupItem[] = [];
    for (const group of accountGroups ?? []) {
      if (!singleAccount) items.push({ kind: "group", group });
      if (!singleAccount && collapsedAccounts.includes(Number(group.account_id))) continue;
      items.push({ kind: "opening", group });
      for (const row of group.rows ?? []) {
        items.push({
          kind: "row",
          row: {
            ...row,
            id: row.id,
            posting_date: row.posting_date ?? "",
            journal_id: row.journal_id,
            journal_number: row.journal_number ?? "",
            account_id: group.account_id,
            account_code: group.account_code,
            account_name: group.account_name,
            reference_number: row.document_number ?? row.reference,
            reference_type: row.reference_type,
          },
        });
      }
      items.push({ kind: "total", group });
    }
    return items;
  }, [accountGroups, collapsedAccounts, singleAccount]);
  const rowVirtualizer = useVirtualizer({
    count: groupedItems.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => denseRows ? 27 : 35,
    overscan: 8,
    scrollMargin,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();

  // Cached measurements are index-based, so clear them when row sizes or item
  // positions change. Otherwise the final spacer can be wrong on density
  // changes, collapses, or a refetched report — that was the trailing blank.
  useEffect(() => {
    rowVirtualizer.measure();
  }, [denseRows, groupedItems, scrollMargin, rowVirtualizer]);
  useEffect(() => {
    if (scrollEl) scrollEl.scrollTop = 0;
  }, [filters, groupByAccount, page, pageSize, scrollEl]);

  const accountTitle = selectedAccount?.account_name ?? selectedGroup?.account_name ?? summary.data?.account_name;
  const accountCode = selectedAccount?.account_code ?? selectedGroup?.account_code ?? summary.data?.account_code;
  const printHeader = [`${filters.date_from || "…"} to ${filters.date_to || "…"}`, accountTitle].filter(Boolean).join(" · ");
  const scopeLabels = activeChips.filter(chip => chip.key === "department_id" || chip.key === "location_id");
  const renderLedgerRow = (row: WorksheetRow, virtualIndex?: number) => {
    const context = [row.supplier_name, row.department_name, row.location_name].filter(Boolean).join(" · ") || row.business_unit_name;
    const source = sourceDocumentPath(row.reference_type, Number(row.reference_id));
    const journalId = Number(row.journal_id);
    const hasJournal = Number.isSafeInteger(journalId) && journalId > 0;
    const selected = Boolean(journalSelection && row.id != null && journalSelection.lineId === row.id);
    const reference = row.reference_number || row.reference_type || "—";
    return <TR key={row.id ?? `${row.account_id}-${virtualIndex}`} ref={virtualIndex === undefined ? undefined : rowVirtualizer.measureElement} data-index={virtualIndex} className="gl-entry-row" data-journal-selected={selected || undefined}>
      <TD>{row.posting_date || "—"}</TD>
      <TD>{hasJournal ? <Link className="gl-journal-link" to={`/journal-entries/${journalId}`} aria-haspopup="dialog" onClick={event => {
        if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        journalTrigger.current = event.currentTarget;
        setJournalSelection({ journalId, lineId: row.id, number: row.journal_number });
      }}>{row.journal_number || "Open journal"}</Link> : row.journal_number || "—"}</TD>
      {!singleAccount && <TD className="max-w-48"><TableCellStack className="max-w-full" primary={row.account_code} secondary={row.account_name} /></TD>}
      <TD className="max-w-60"><span className="block truncate" title={row.description ?? undefined}>{row.description || "—"}</span></TD>
      <TD className="max-w-40">{source ? <Link className="gl-source-link block truncate" title={reference} to={source}>{reference}</Link>
        : <span className="block truncate" title={reference}>{reference}</span>}</TD>
      <TD numeric>{movementAmount(row.debit)}</TD>
      <TD numeric>{movementAmount(row.credit)}</TD>
      <TD numeric className="font-semibold">{amount(row.balance)}</TD>
      <TD className="max-w-44"><span className="block truncate" title={context ?? undefined}>{context || "—"}</span></TD>
    </TR>;
  };
  const renderGroupItem = (item: GroupItem, index: number) => {
    if (item.kind === "row") return renderLedgerRow(item.row, index);
    const { group } = item;
    const id = Number(group.account_id);
    const collapsed = collapsedAccounts.includes(id);
    if (item.kind === "group") return <TR key={`group-${id}`} ref={rowVirtualizer.measureElement} data-index={index} className="gl-group-row">
      <TD colSpan={columnCount}>
        <button type="button" onClick={() => setCollapsedAccounts(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])}
          aria-expanded={!collapsed} className="gl-group-toggle">
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <span className="font-mono text-xs text-neutral-600">{group.account_code}</span> {group.account_name}
        </button>
        <span className="ml-3 text-[11px] text-neutral-600">{group.rows?.length ?? 0} entries</span>
        {collapsed && <span className="ml-3 text-[11px] text-neutral-600">Closing {amount(group.closing_balance)}</span>}
      </TD>
    </TR>;
    const opening = item.kind === "opening";
    return <TR key={`${item.kind}-${id}`} ref={rowVirtualizer.measureElement} data-index={index} className={opening ? "gl-opening-row" : "gl-total-row"}>
      <TD colSpan={leadingColumns}>{opening ? "Opening balance" : "Period totals and closing balance"}</TD>
      <TD numeric>{opening ? "" : amount(group.total_debit)}</TD>
      <TD numeric>{opening ? "" : amount(group.total_credit)}</TD>
      <TD numeric>{amount(opening ? group.opening_balance : group.closing_balance)}</TD>
      <TD />
    </TR>;
  };

  return <DataWorkspace area="Accounting" className="print-document gl-data-first">
    <style>{`@page { size: landscape; margin: 10mm; }`}</style>
    <PageHeader className="print:hidden" title="General Ledger" actions={<>
      <ReportPicker />
      <PrintPreviewButton src={printSrc} title="General Ledger" ariaLabel="Preview general ledger" label="Print" />
      <ExportButton scope="filtered" format="excel" label="Export Excel" loading={exporting} onClick={handleExport} />
    </>} />
    <div className="hidden print:block"><h1 className="text-2xl font-bold">MMH-Connect</h1><h2 className="text-xl font-semibold">General Ledger</h2><p className="text-xs text-slate-600">{printHeader}</p><p className="text-xs text-slate-500">Printed {new Date().toLocaleString()}</p></div>
    <div className="gl-toolbar print:hidden">
      <fieldset className="gl-period">
        <legend className="sr-only">Period</legend>
        <label>From <input className="gl-date" aria-label="From date" type="date" value={filters.date_from} onChange={event => change("date_from", event.target.value)} /></label>
        <label>To <input className="gl-date" aria-label="To date" type="date" value={filters.date_to} onChange={event => change("date_to", event.target.value)} /></label>
      </fieldset>
      <label className="gl-unit">Unit
        <select aria-label="Business unit" value={filters.business_unit_id} onChange={event => {
          const business_unit_id = event.target.value;
          setFilters(current => ({ ...current, business_unit_id, location_id: "", department_id: "" }));
          setPage(1);
        }}>
          {businessUnits.data?.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
          <option value="">Consolidated</option>
        </select>
      </label>
      <Button type="button" variant="outline" aria-expanded={showFilters} onClick={() => setShowFilters(true)}>
        <SlidersHorizontal size={14} /> Filters{activeAdvancedFilters ? ` (${activeAdvancedFilters})` : ""}
      </Button>
      <label className="gl-search">
        <Search size={14} aria-hidden="true" />
        <input aria-label="Search general ledger" placeholder="Search journal, document or description" value={filters.search} onChange={event => change("search", event.target.value)} />
      </label>
      {canManage && <Button type="button" variant="outline" title="COA Mapping" aria-label="COA Mapping" onClick={() => setMappingOpen(true)}><ShieldCheck size={14} /> COA Mapping</Button>}
    </div>
    <div className="gl-scope print:hidden">
      <span>Includes posted entries and recognized drafts</span>
      {scopeLabels.map(chip => <span key={chip.key}>{chip.label} · {chip.value}</span>)}
      {balanceIsFiltered && <span>Balances include all movements in scope</span>}

    </div>
    {activeChips.length > 0 && <div className="gl-chips print:hidden">
      {activeChips.map(chip => <button key={chip.key} type="button" onClick={() => change(chip.key, "")} title={`Remove ${chip.label} filter`} className="gl-chip">
        <span>{chip.label} · {chip.value}</span><X size={11} aria-hidden="true" />
      </button>)}
      <button type="button" onClick={clearAllChips} className="text-[11px] text-neutral-700 underline underline-offset-2">Clear all</button>
    </div>}
    {exportError && <p role="alert" className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-800 print:hidden">{exportError}</p>}
    <Dialog open={showFilters} onOpenChange={setShowFilters}>
      <DialogContent className="max-w-3xl">
        <DialogHeader><DialogTitle>General Ledger filters</DialogTitle></DialogHeader>
        <DialogBody>
          <p className="mb-3 text-xs text-slate-500">Filters update the report immediately. Close this panel to return to the ledger; dates and business unit remain available on the main screen.</p>
          <div className="space-y-3">

        <div className="grid gap-2 md:grid-cols-3">
          <label className="text-xs">Search Type
            <select className={`${input} mt-0.5 w-full`} value={filters.search_type} onChange={event=>change("search_type",event.target.value)}>
              <option value="ALL">All fields</option><option value="JOURNAL">Journal No.</option><option value="DOCUMENT">Document No.</option><option value="DESCRIPTION">Description</option><option value="ACCOUNT">Account</option><option value="SUPPLIER">Supplier</option>
            </select>
          </label>
          <SearchableSelect inlineDropdown maxOptions={Number.POSITIVE_INFINITY} label="Single Account" value={filters.account_id ? Number(filters.account_id) : undefined} disabled={accounts.isLoading} placeholder="Exact account..." options={(accounts.data ?? []).map(account => ({ id: account.id, label: `${account.account_code} — ${account.account_name}${account.is_active ? "" : " (Inactive)"}`, keywords: [account.account_code ?? "", account.account_name ?? ""] }))} onChange={id => chooseAccount(id ? String(id) : "")} />
          <select className={input} aria-label="Document type" value={filters.reference_type} onChange={event => change("reference_type", event.target.value)}><option value="">All document types</option><option>SUPPLIER_INVOICE</option><option>SUPPLIER_PAYMENT</option><option>MANUAL</option></select>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          <SearchableSelect inlineDropdown dropdownPlacement="top" maxOptions={Number.POSITIVE_INFINITY} label="From Account" value={filters.account_from_id ? Number(filters.account_from_id) : undefined} disabled={accounts.isLoading || Boolean(filters.account_id)} placeholder="Start account..." options={(accounts.data ?? []).map(account => ({ id: account.id, label: `${account.account_code} — ${account.account_name}${account.is_active ? "" : " (Inactive)"}`, keywords: [account.account_code ?? "", account.account_name ?? ""] }))} onChange={(id) => change("account_from_id", id ? String(id) : "")} />
          <SearchableSelect inlineDropdown dropdownPlacement="top" maxOptions={Number.POSITIVE_INFINITY} label="To Account" value={filters.account_to_id ? Number(filters.account_to_id) : undefined} disabled={accounts.isLoading || Boolean(filters.account_id)} placeholder="End account..." options={(accounts.data ?? []).map(account => ({ id: account.id, label: `${account.account_code} — ${account.account_name}${account.is_active ? "" : " (Inactive)"}`, keywords: [account.account_code ?? "", account.account_name ?? ""] }))} onChange={(id) => change("account_to_id", id ? String(id) : "")} />
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          <SearchableSelect inlineDropdown dropdownPlacement="top" label="Supplier" value={filters.supplier_id ? Number(filters.supplier_id) : undefined} disabled={suppliers.isLoading} placeholder="Select supplier..." options={(suppliers.data ?? []).map(item => ({ id: item.id, label: `${item.code} — ${item.name}`, keywords: [item.code, item.name] }))} onChange={id => change("supplier_id", id ? String(id) : "")}/>
          <SearchableSelect inlineDropdown dropdownPlacement="top" label="Department" value={filters.department_id ? Number(filters.department_id) : undefined} disabled={departments.isLoading} placeholder="Select department..." options={(departments.data ?? []).map(item => ({ id: item.id, label: `${item.code} — ${item.name}`, keywords: [item.code, item.name] }))} onChange={id => change("department_id", id ? String(id) : "")}/>
          <SearchableSelect inlineDropdown dropdownPlacement="top" label="Location" value={filters.location_id ? Number(filters.location_id) : undefined} disabled={locations.isLoading} placeholder={locations.isLoading ? "Loading locations..." : "Type location code or name..."} options={(locations.data ?? []).map(item => ({ id: item.id, label: `${item.code} — ${item.name}`, keywords: [item.code ?? "", item.name ?? ""] }))} onChange={(id) => change("location_id", id ? String(id) : "")} />
        </div>

          </div>
        </DialogBody>
        <DialogFooter><div className="flex w-full items-center justify-between gap-2">
          <button type="button" className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50" onClick={() => {
            setFilters(current => ({...current, search_type: "ALL", account_id: "", account_ids: "", account_from_id: "", account_to_id: "", reference_type: "", supplier_id: "", department_id: "", location_id: ""}));
            setPage(1);
          }}>Clear advanced filters</button>
          <Button type="button" size="sm" onClick={() => setShowFilters(false)}>Close</Button>
        </div></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={showDisplayTools} onOpenChange={setShowDisplayTools}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Ledger display</DialogTitle></DialogHeader>
        <DialogBody>
          <p className="mb-3 text-xs text-slate-500">Choose how many transaction rows fit on your screen.</p>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-xs font-semibold text-slate-700">Row spacing</legend>
            <label className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 p-2 text-sm">
              <input type="radio" name="gl-density" checked={denseRows} onChange={() => setDenseRows(true)}/> Dense — more entries visible
            </label>
            <label className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 p-2 text-sm">
              <input type="radio" name="gl-density" checked={!denseRows} onChange={() => setDenseRows(false)}/> Comfortable — more spacing
            </label>
          </fieldset>
        </DialogBody>
        <DialogFooter><Button size="sm" onClick={() => setShowDisplayTools(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="gl-worksheet">
      <LedgerAccountPicker accounts={accounts.data} activeId={filters.account_id} loading={accounts.isLoading} onSelect={chooseAccount} />
      <div className="gl-main" ref={worksheet}>
        <Card className="workspace-data">
          <div className="gl-account-header print:hidden">
            <h2 tabIndex={-1} ref={ledgerHeading}>
              {accountCode && <span className="gl-account-code">{accountCode}</span>}
              {singleAccount ? accountTitle ?? `Account #${filters.account_id}` : "All accounts"}
            </h2>
            <div className="gl-view-tools">
              <span>Amounts in IDR</span>
              <select aria-label="Ledger view" value={groupByAccount ? "accounts" : "transactions"} onChange={event => {
                setGroupByAccount(event.target.value === "accounts");
                setPage(1);
              }}>
                <option value="accounts">By account</option>
                <option value="transactions">Transactions</option>
              </select>
              <Button type="button" size="sm" variant="outline" onClick={() => setShowDisplayTools(true)}>Display</Button>
            </div>
          </div>
          {singleAccount && <dl className="gl-account-metrics print:hidden">
            {accountMetrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{amount(value)}</dd></div>)}
          </dl>}
          <Table variant="grid" stickyHeader density="compact"
            className={`workspace-ledger-table ${singleAccount ? "gl-single-account" : ""} ${denseRows ? "gl-compact-ledger" : ""}`}
            containerClassName="gl-ledger-viewport overflow-auto border-0 shadow-none print:max-h-none print:min-h-0 print:overflow-visible">
            <THead><TR><TH scope="col">Date</TH><TH scope="col">Journal</TH>{!singleAccount && <TH scope="col">Account</TH>}<TH scope="col">Description</TH><TH scope="col">Source document</TH><TH scope="col" numeric>Debit</TH><TH scope="col" numeric>Credit</TH><TH scope="col" numeric>Running balance</TH><TH scope="col">Context</TH></TR></THead>
            <TBody>
              {activeLoading && <GlTableSkeleton columnCount={columnCount} />}
              {activeError && <TR><TD colSpan={columnCount}><div role="alert" className="space-y-2 py-3 whitespace-normal text-red-800">
                <div className="font-semibold">Ledger could not be loaded.</div>
                <p className="text-xs">{apiErrorMessage(groupByAccount ? groupedReport.error : ledger.error, "Unable to load the general ledger.")}</p>
                <Button size="sm" variant="outline" onClick={() => activeRefetch()}><RotateCw size={14} /> Retry</Button>
              </div></TD></TR>}
              {!activeLoading && !activeError && !activeTotalItems && !groupedItems.length && <TR><TD colSpan={columnCount}><Empty className="border-0 bg-transparent py-8 whitespace-normal" title="No entries match these filters." description="Adjust the date range, accounts, or document filters." action={<Button size="sm" variant="outline" onClick={() => setShowFilters(true)}>Adjust filters</Button>} /></TD></TR>}
              {!activeError && !groupByAccount && (ledger.data?.items ?? []).map(row => renderLedgerRow(row))}
              {!activeError && groupByAccount && groupedItems.length > 0 && virtualRows.length > 0 && (() => {
                const paddingTop = Math.max(0, virtualRows[0].start - scrollMargin);
                const paddingBottom = Math.max(0, rowVirtualizer.getTotalSize() - scrollMargin - virtualRows[virtualRows.length - 1].end);
                return <>
                  {paddingTop > 0 && <TR className="gl-v-spacer"><TD colSpan={columnCount} style={{ height: paddingTop }} /></TR>}
                  {virtualRows.map(virtualRow => renderGroupItem(groupedItems[virtualRow.index], virtualRow.index))}
                  {paddingBottom > 0 && <TR className="gl-v-spacer"><TD colSpan={columnCount} style={{ height: paddingBottom }} /></TR>}
                </>;
              })()}
              {!activeError && groupByAccount && groupedItems.length > 0 && virtualRows.length === 0 && <TR><TD colSpan={columnCount}><Loading size="sm" message="Loading account entries…" /></TD></TR>}
            </TBody>
          </Table>
          <div className="gl-statusbar print:hidden" aria-label="Ledger summary and controls">
            <ModuleSummary metrics={summaryMetrics} />
            {!scoped && difference != null && <Badge variant={difference ? "danger" : "secondary"}>{difference ? "Out of balance" : "Balanced"}</Badge>}
            {!groupByAccount && <div className="gl-pagination">
              <span>Page {page}/{Math.max(ledger.data?.total_pages ?? 0, 1)}</span>
              <label>Rows <select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}>
                <option value={50}>50</option><option value={100}>100</option>{pageSize === 200 && <option value={200}>200</option>}
              </select></label>
              <Button size="sm" variant="outline" aria-label="Previous page" disabled={!ledger.data?.has_previous} onClick={() => setPage(page - 1)}>‹</Button>
              <Button size="sm" variant="outline" aria-label="Next page" disabled={!ledger.data?.has_next} onClick={() => setPage(page + 1)}>›</Button>
            </div>}
          </div>
        </Card>
      </div>
    </div>
    {journalSelection && <LedgerJournalPanel selection={journalSelection} onClose={() => setJournalSelection(null)} onRestoreFocus={() => {
      if (journalTrigger.current?.isConnected) journalTrigger.current.focus();
      else ledgerHeading.current?.focus();
    }} />}
    <CoaMappingPanel open={mappingOpen} onClose={() => setMappingOpen(false)} mode="classification" kind="PROFIT_LOSS" canManage={canManage} />
  </DataWorkspace>;
}
