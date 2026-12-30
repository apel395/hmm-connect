import { journalFilterParams } from "./journalFilters";
import { journalAllowsBulk } from "./journalState";
import { GENERIC_REPORT_PRINT_NOTE } from "@/components/common/reportActionCopy";
import { ExportButton } from "@/components/common/ReportActions";
import WorkspaceFullscreenButton from "@/components/workspace/WorkspaceFullscreenButton";
import { exportJournalRegisterXlsx } from "./journalExcel";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, SlidersHorizontal } from "lucide-react";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import PrintPreviewButton from "@/components/print/PrintPreviewButton";
import Input from "@/components/ui/Input";
import Dialog, { DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import CurrencyInput from "@/components/form/CurrencyInput";
import SearchableSelect from "@/components/form/SearchableSelect";
import JournalBulkImportDialog from "./JournalBulkImportDialog";
import JournalRegisterTable from "./JournalRegisterTable";
import JournalLinesTable from "./JournalLinesTable";
import JournalLinesPreview from "./JournalLinesPreview";
import { journalMonthRange, journalSelectedMonth } from "./journalRegisterPeriod";
import { filterBusinessUnits, listDepartments, listLocations } from "@/modules/admin/organization/api";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { supplierApi } from "@/modules/master/suppliers/api/supplierApi";
import { todayLocal } from "@/utils/dateConstraints";
import { bulkJournalAction, createJournal, journalAction, listJournals, getJournalScope, getJournalCopyTemplate, type Journal } from "./api";
import { paymentAction } from "@/modules/finance/payments/api";
import useAuthorization from "@/hooks/useAuthorization";
import { formatMoney } from "@/utils/formatMoney";

import useFormRecovery from "@/hooks/useFormRecovery";
import FormRecoveryActions from "@/components/form/FormRecoveryActions";

type Line = { account_id: number; debit: number; credit: number; description: string; department_id?: number | null; supplier_id?: number | null };
const registerReturnKey = "journal-register-return";
const workspaceFiltersKey = "journal-workspace-filters";

function readWorkspaceFilters() {
  try {
    return new URLSearchParams(window.sessionStorage.getItem(workspaceFiltersKey) ?? "");
  } catch {
    return new URLSearchParams();
  }
}

function restoreRegisterFilters(query: string) {
  try {
    const saved = window.sessionStorage.getItem(registerReturnKey);
    window.sessionStorage.removeItem(registerReturnKey);
    const filters = new URLSearchParams(saved ?? "");
    return filters.get("register_query") === query ? filters : new URLSearchParams();
  } catch {
    return new URLSearchParams();
  }
}

const blankLine = (): Line => ({ account_id: 0, debit: 0, credit: 0, description: "" });

type JournalInput = { copiedFromId?: number; postingDate: string; documentNumber: string; description: string; businessUnitId?: number; departmentId?: number; locationId?: number; lines: Line[] };
const validInput = (v: unknown): v is JournalInput => { const x = v as JournalInput; return !!x && typeof x.postingDate === "string" && typeof x.documentNumber === "string" && typeof x.description === "string" && Array.isArray(x.lines) && x.lines.every(l => typeof l.account_id === "number" && typeof l.debit === "number" && typeof l.credit === "number" && typeof l.description === "string"); };

export default function JournalListPage() {
  const nav = useNavigate();
  const [urlFilters] = useSearchParams();
  const appliedQuery = useRef<string | null>(null);
  const [dateFrom,setDateFrom] = useState("");
  const [dateTo,setDateTo] = useState("");
  const [filterAccountId,setFilterAccountId] = useState<number>();
  const [filterDepartmentId,setFilterDepartmentId] = useState<number>();
  const [referenceType,setReferenceType] = useState("");
  const [balanceState,setBalanceState] = useState("ALL");
  const [differenceAmount,setDifferenceAmount] = useState("");
  const client = useQueryClient();
  const { isSuperuser } = useAuthorization();
  const canBulkManage = isSuperuser();
  const [page, setPage] = useState(1);
  const [view, setView] = useState<"register" | "lines">("register");
  const [previewId, setPreviewId] = useState<number>();
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const showLines = view === "lines";
  const [pageSize, setPageSize] = useState(() => Number(window.localStorage.getItem("journal-page-size")) === 100 ? 100 : 50);
  const [showFilters, setShowFilters] = useState(false);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [filterUnitId, setFilterUnitId] = useState<number>();
  const [scopeReady, setScopeReady] = useState(false);
  const [copiedFromId, setCopiedFromId] = useState<number>();
  const scope = useQuery({ queryKey: ["journal-scope"], queryFn: getJournalScope });
  const [filterLocationId, setFilterLocationId] = useState<number>();
  const [filterSupplierId, setFilterSupplierId] = useState<number>();
  const [open, setOpen] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [postingDate, setPostingDate] = useState(todayLocal());
  const [documentNumber, setDocumentNumber] = useState("");
  const [description, setDescription] = useState("Salary journal");
  const [businessUnitId, setBusinessUnitId] = useState<number>();
  const [departmentId, setDepartmentId] = useState<number>();
  const [locationId, setLocationId] = useState<number>();
  const [lines, setLines] = useState<Line[]>([blankLine(), blankLine()]);
  const recovery = useFormRecovery("journal:create", { copiedFromId, postingDate, documentNumber, description, businessUnitId, departmentId, locationId, lines }, open, validInput);
  const openCreate = () => {
    const saved = recovery.load();
    if (saved) { setCopiedFromId(saved.copiedFromId); setPostingDate(saved.postingDate); setDocumentNumber(saved.documentNumber); setDescription(saved.description); setBusinessUnitId(saved.businessUnitId); setDepartmentId(saved.departmentId); setLocationId(saved.locationId); setLines(saved.lines); recovery.notifyRestored(); }
    if (!saved) { setCopiedFromId(undefined); setBusinessUnitId(filterUnitId); setLocationId(filterLocationId ?? scope.data?.default_location_id ?? undefined); }
    setOpen(true);
  };
  const discardInput = () => { recovery.clear(); setCopiedFromId(undefined); setOpen(false); setPostingDate(todayLocal()); setDocumentNumber(""); setDescription("Salary journal"); setBusinessUnitId(undefined); setDepartmentId(undefined); setLocationId(undefined); setLines([blankLine(), blankLine()]); };
  const [selected, setSelected] = useState<number[]>([]);
  const [exporting, setExporting] = useState(false);

  const filterParams = journalFilterParams({search,status,business_unit_id:filterUnitId,location_id:filterLocationId,supplier_id:filterSupplierId,
    date_from:dateFrom,date_to:dateTo,account_id:filterAccountId,department_id:filterDepartmentId,reference_type:referenceType,
    balance_state:balanceState,difference_amount:differenceAmount});
  const q = useQuery({ queryKey:["journal-entries",page,pageSize,filterParams],queryFn:()=>listJournals({...filterParams,page,page_size:pageSize}),enabled:scopeReady });
  const filterAccounts = useQuery({queryKey:["journal-filter-accounts"],queryFn:()=>getAllAccountLookup(),enabled:showFilters || Boolean(filterAccountId)});
  const filterDepartments = useQuery({queryKey:["journal-filter-departments",filterUnitId,filterLocationId],queryFn:()=>listDepartments({business_unit_id:filterUnitId,location_id:filterLocationId}),enabled:showFilters});
  const accounts = useQuery({ queryKey: ["journal-account-lookup"], queryFn: () => getAllAccountLookup({ is_posting: true, is_active: true }), enabled: open });
  const businessUnits = useQuery({ queryKey: ["business-units", "manual-journal", "active"], queryFn: () => filterBusinessUnits({ is_active: true }), enabled: open });
  const departments = useQuery({ queryKey: ["journal-departments", businessUnitId, locationId], queryFn: () => listDepartments({ business_unit_id: businessUnitId, location_id: locationId, is_active: true }), enabled: open && Boolean(businessUnitId && locationId) });
  const locations = useQuery({ queryKey: ["journal-locations", businessUnitId], queryFn: () => listLocations({ business_unit_id: businessUnitId, is_active: true }), enabled: open && Boolean(businessUnitId) });
  const filterLocations = useQuery({ queryKey: ["journal-filter-locations", "active"], queryFn: () => listLocations({ is_active: true }) });
  const filterSuppliers = useQuery({ queryKey: ["journal-filter-suppliers"], queryFn: () => supplierApi.lookup("", 100) });

  useEffect(() => {
    const query = urlFilters.toString();
    if (!scope.data || appliedQuery.current===query) return;
    appliedQuery.current=query;
    const saved = query ? restoreRegisterFilters(query) : new URLSearchParams();
    const workspace = query ? new URLSearchParams() : readWorkspaceFilters();
    const filters = saved.size ? saved : query ? urlFilters : workspace;
    const unit=Number(filters.get("business_unit_id"))||undefined;
    const location=Number(filters.get("location_id"))||undefined;
    setFilterUnitId(!scope.data.location_locked&&filters.get("business_unit_id")==="all"?undefined:unit&&scope.data.units.some(row=>row.id===unit)?unit:scope.data.default_business_unit_id??undefined);
    setFilterLocationId(scope.data.location_locked?scope.data.default_location_id??undefined:filters.get("location_id")==="all"?undefined:location&&scope.data.locations.some(row=>row.id===location)?location:scope.data.default_location_id??undefined);
    setBusinessUnitId(scope.data.default_business_unit_id??undefined);
    setLocationId(scope.data.default_location_id??undefined);
    setSearch(filters.get("search")||"");setStatus(filters.get("status")||"");
    setView(filters.get("view") === "lines" ? "lines" : "register");
    setDateFrom(filters.get("date_from")||"");setDateTo(filters.get("date_to")||"");
    setFilterAccountId(Number(filters.get("account_id"))||undefined);
    setFilterDepartmentId(Number(filters.get("department_id"))||undefined);
    setFilterSupplierId(Number(filters.get("supplier_id"))||undefined);
    setReferenceType(filters.get("reference_type")||"");
    setBalanceState(filters.get("balance_state")||"ALL");setDifferenceAmount(filters.get("difference_amount")||"");
    setShowFilters(filters.has("more_filters") ? filters.get("more_filters") === "1" : Boolean(query && !saved.size));
    if (filters.get("page_size") === "100") setPageSize(100);
    setPage(filters.size ? Math.max(1, Number(filters.get("page")) || 1) : 1);setScopeReady(true);
  }, [scope.data,urlFilters]);
  useEffect(() => {
    if (!scopeReady) return;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filterParams)) {
      if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
    }
    params.set("business_unit_id", filterUnitId ? String(filterUnitId) : "all");
    params.set("location_id", filterLocationId ? String(filterLocationId) : "all");
    params.set("page", String(page));
    params.set("view", view);
    params.set("page_size", String(pageSize));
    params.set("more_filters", showFilters ? "1" : "0");
    try { window.sessionStorage.setItem(workspaceFiltersKey, params.toString()); } catch { /* storage unavailable */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeReady, search, status, filterUnitId, filterLocationId, filterSupplierId, dateFrom, dateTo, filterAccountId, filterDepartmentId, referenceType, balanceState, differenceAmount, page, pageSize, showFilters, view]);
  useEffect(() => { setSelected([]); }, [page,pageSize,search,status,filterUnitId,filterLocationId,filterSupplierId,dateFrom,dateTo,filterAccountId,filterDepartmentId,referenceType,balanceState,differenceAmount]);
  useEffect(() => window.localStorage.setItem("journal-page-size", String(pageSize)), [pageSize]);
  useEffect(() => { if (open && !businessUnitId && businessUnits.data?.length === 1) setBusinessUnitId(businessUnits.data[0].id); }, [open, businessUnitId, businessUnits.data]);

  const totals = useMemo(() => lines.reduce((sum, line) => ({ debit: sum.debit + line.debit, credit: sum.credit + line.credit }), { debit: 0, credit: 0 }), [lines]);
  const validLines = lines.filter((line) => line.account_id > 0 && (line.debit > 0 || line.credit > 0));
  const refreshFinance = useCallback(() => { client.invalidateQueries({ queryKey: ["journal-entries"] }); client.invalidateQueries({ queryKey: ["journal-entry"] }); client.invalidateQueries({ queryKey: ["general-ledger"] }); client.invalidateQueries({ queryKey: ["trial-balance"] }); client.invalidateQueries({ queryKey: ["accounts-payable-aging"] }); client.invalidateQueries({ queryKey: ["ap-reporting"] }); client.invalidateQueries({ queryKey: ["supplier-invoices"] }); client.invalidateQueries({ queryKey: ["supplier-invoice"] }); client.invalidateQueries({ queryKey: ["eligible-payment-invoices"] }); client.invalidateQueries({ queryKey: ["eligible-payment-suppliers"] }); client.invalidateQueries({ queryKey: ["payments"] }); client.invalidateQueries({ queryKey: ["payment"] }); client.invalidateQueries({ queryKey: ["finance-dashboard"] }); client.invalidateQueries({ queryKey: ["balance-sheet"] }); client.invalidateQueries({ queryKey: ["profit-loss"] }); }, [client]);
  const voidSourcePayment = useMutation({ mutationFn: (paymentId: number) => paymentAction(paymentId, "void"), onSuccess: () => { toast.success("Payment and its draft journal were voided."); refreshFinance(); }, onError: (error: any) => toast.error(error?.response?.data?.detail || "Payment could not be voided.") });
  const lifecycle = useMutation({ mutationFn: ({ id, action }: { id: number; action: "post" | "unpost" }) => journalAction(id, action), onSuccess: (_, vars) => { toast.success(vars.action === "post" ? "Journal posted." : "Journal returned to draft."); refreshFinance(); }, onError: (error: any) => toast.error(error?.response?.data?.detail || "Journal action failed.") });
  const bulkLifecycle = useMutation({ mutationFn: ({ ids, action }: { ids: number[]; action: "post" | "unpost" }) => bulkJournalAction(ids, action), onSuccess: (result) => { toast.success(`${result.processed} journal(s) changed to ${result.status}.`); setSelected([]); refreshFinance(); }, onError: (error: any) => toast.error(error?.response?.data?.detail || "Bulk journal action failed. No journals were changed.") });
  const openJournal = (id: number) => {
    const filters = new URLSearchParams();
    for (const [key, value] of Object.entries(filterParams)) filters.set(key, String(value));
    filters.set("business_unit_id", filterUnitId ? String(filterUnitId) : "all");
    filters.set("location_id", filterLocationId ? String(filterLocationId) : "all");
    filters.set("register_query", urlFilters.toString());
    filters.set("page", String(page));
    filters.set("page_size", String(pageSize));
    filters.set("view", view);
    filters.set("more_filters", showFilters ? "1" : "0");
    try {
      window.sessionStorage.setItem(registerReturnKey, filters.toString());
    } catch {
      // Keep navigation available when storage is disabled.
    }
    nav(`/journal-entries/${id}`);
  };
  const save = useMutation({ mutationFn: () => createJournal({ copied_from_journal_id: copiedFromId, posting_date: postingDate, document_type: "MANUAL_JOURNAL", document_number: documentNumber.trim(), reference_type: "MANUAL", reference_id: 0, description: description.trim() || undefined, business_unit_id: businessUnitId!, department_id: departmentId ?? null, location_id: locationId ?? null, lines: validLines.map((line) => ({ ...line, description: line.description || undefined, business_unit_id: businessUnitId, department_id: line.department_id === undefined ? departmentId ?? null : line.department_id, location_id: locationId ?? null })) }), onSuccess: (journal) => { toast.success("Journal entry created."); setCopiedFromId(undefined); recovery.clear(); setOpen(false); setPostingDate(todayLocal()); setDocumentNumber(""); setDescription("Salary journal"); setDepartmentId(undefined); setLocationId(undefined); setBusinessUnitId(businessUnits.data?.length === 1 ? businessUnits.data[0].id : undefined); setLines([blankLine(), blankLine()]); refreshFinance(); openJournal(journal.id); }, onError: (error: any) => toast.error(typeof error?.response?.data?.detail === "string" ? error.response.data.detail : "Journal entry could not be created.") });
  const copy = useMutation({ mutationFn: getJournalCopyTemplate, onSuccess: template => {
    const saved = recovery.load();
    if (saved && !window.confirm("Replace the saved journal form with this copy?")) return;
    setCopiedFromId(template.copied_from_journal_id); setPostingDate(todayLocal());
    setDocumentNumber(""); setDescription(template.description || "");
    setBusinessUnitId(template.business_unit_id ?? scope.data?.locations.find(row => row.id === template.location_id)?.business_unit_id ?? undefined);
    setLocationId(template.location_id ?? undefined); setDepartmentId(template.department_id ?? undefined);
    setLines(template.lines.map(line => ({ account_id: line.account_id, debit: Number(line.debit), credit: Number(line.credit), description: line.description || "", department_id: line.department_id, supplier_id: line.supplier_id })));
    setOpen(true);
  }, onError: () => toast.error("Journal could not be copied.") });
  const updateLine = (index: number, patch: Partial<Line>) => setLines(lines.map((line, i) => i === index ? { ...line, ...patch } : line));
  const balanced = totals.debit > 0 && Math.abs(totals.debit - totals.credit) < 0.005;
  const valid = Boolean(documentNumber.trim() && businessUnitId && locationId && validLines.length >= 1 && postingDate && (!departmentId || departments.data?.some(department => department.id === departmentId)));
  const changeBusinessUnit = (value?: number) => { setBusinessUnitId(value); setDepartmentId(undefined); setLocationId(undefined); };
  const createJournalEntry = () => { if (!locationId) return toast.error("Select a work location."); save.mutate(); };
  const visibleRows: Journal[] = useMemo(() => q.data?.items ?? [], [q.data?.items]);
  const previewJournal = visibleRows.find((row) => row.id === previewId);
  const pageLineCount = visibleRows.reduce((count, row) => count + (row.lines?.length ?? 0), 0);
  const unitNames = useMemo(() => new Map(scope.data?.units.map(({ id, name }) => [id, name])), [scope.data?.units]);
  const visibleTotals = useMemo(() => visibleRows.reduce((sum, row) => ({ debit: sum.debit + Number(row.total_debit || 0), credit: sum.credit + Number(row.total_credit || 0) }), { debit: 0, credit: 0 }), [visibleRows]);
  const filteredJournalTotals = q.data?.summary?.total_debit != null && q.data?.summary?.total_credit != null
    ? { debit: Number(q.data.summary.total_debit), credit: Number(q.data.summary.total_credit) }
    : null;
  const printQuery = new URLSearchParams(Object.fromEntries(Object.entries(filterParams).map(([key,value])=>[key,String(value)]))).toString();
  const printSrc = `/journal/register/print${printQuery ? `?${printQuery}` : ""}`;
  const selectedRows = visibleRows.filter((row) => selected.includes(row.id));
  const bulkCandidates = (action: "post" | "unpost") => selectedRows.filter((row) => journalAllowsBulk(row, action)).map((row) => row.id);
  const runBulk = (action: "post" | "unpost") => { const ids = bulkCandidates(action); if (!ids.length) return toast.error(`No eligible ${action === "post" ? "draft" : "posted"} journals selected.`); const verb = action === "post" ? "Post" : "Unpost"; if (!window.confirm(`${verb} ${ids.length} selected journal(s)?\n\nThis operation is atomic. If one journal fails validation, none will be changed.`)) return; bulkLifecycle.mutate({ ids, action }); };
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((row) => selected.includes(row.id));
  const toggleAllVisible = () => setSelected(allVisibleSelected ? [] : visibleRows.map((row) => row.id));
  const buOptions=(businessUnits.data??[]).filter(item => !scope.data?.location_locked || scope.data.units.some(unit => unit.id === item.id)).map((item:any)=>({id:item.id,label:`${item.code} — ${item.name}`,keywords:[item.code??"",item.name??""]}));
  const departmentOptions=(departments.data??[]).map((item:any)=>({id:item.id,label:`${item.code} — ${item.name}`,keywords:[item.code??"",item.name??""]}));
  const locationOptions=(locations.data??[]).map((item:any)=>({id:item.id,label:`${item.code} — ${item.name}`,keywords:[item.code??"",item.name??""]}));
  const filterLocationOptions=(scope.data?.locations??filterLocations.data??[]).filter(item => !filterUnitId || item.business_unit_id === filterUnitId).map((item:any)=>({id:item.id,label:`${item.code} — ${item.name}`,keywords:[item.code??"",item.name??""]}));
  const filterSupplierOptions=(filterSuppliers.data??[]).map((item:any)=>({id:item.id,label:`${item.code} — ${item.name}`,keywords:[item.code??"",item.name??""]}));
  const accountOptions=(accounts.data??[]).map((account:any)=>({id:account.id,label:`${account.account_code} — ${account.account_name}`,keywords:[account.account_code,account.account_name,account.account_type,account.account_subtype]}));
  const selectedMonth = journalSelectedMonth(dateFrom, dateTo);
  const changeMonth = (month: string) => {
    const range = journalMonthRange(month);
    setDateFrom(range?.from ?? "");
    setDateTo(range?.to ?? "");
    setPage(1);
  };
  const clearJournalFilters = () => {
    setSearch(""); setStatus(""); setDateFrom(""); setDateTo("");
    setReferenceType(""); setBalanceState("ALL"); setDifferenceAmount("");
    setFilterAccountId(undefined); setFilterDepartmentId(undefined); setFilterSupplierId(undefined);
    if (!scope.data?.location_locked) setFilterLocationId(undefined);
    setPage(1);
  };
  const advancedFilterCount = [filterAccountId, filterDepartmentId, filterSupplierId, filterLocationId, balanceState !== "ALL", differenceAmount, dateFrom && !selectedMonth, dateTo && !selectedMonth].filter(Boolean).length;
  const filteredDifference = filteredJournalTotals ? filteredJournalTotals.debit - filteredJournalTotals.credit : null;
  const hasDifference = filteredDifference !== null && Math.abs(filteredDifference) > 0.005;
  const formatAmount = formatMoney;

  const activeChips = [
    search && `Search: ${search}`,
    selectedMonth && `Period: ${selectedMonth}`,
    !selectedMonth && (dateFrom || dateTo) && `Dates: ${dateFrom || "Any"} – ${dateTo || "Any"}`,
    status && `Status: ${status}`,
    referenceType && `Source: ${referenceType.replaceAll("_", " ")}`,
    filterUnitId && `Unit: ${scope.data?.units.find(unit => unit.id === filterUnitId)?.name ?? filterUnitId}`,
    filterLocationId && `Location: ${filterLocationOptions.find(item => item.id === filterLocationId)?.label ?? filterLocationId}`,
    filterAccountId && `Account: ${filterAccounts.data?.find(account => account.id === filterAccountId)?.account_code ?? filterAccountId}`,
    filterDepartmentId && `Department: ${filterDepartmentId}`,
    filterSupplierId && `Supplier: ${filterSupplierId}`,
    balanceState !== "ALL" && `Balance: ${balanceState}`,
    differenceAmount && `Difference: ${differenceAmount}`,
  ].filter(Boolean) as string[];

  const exportRegister = async () => {
    setExporting(true);
    try {
      await exportJournalRegisterXlsx(filterParams);
    } catch {
      toast.error("Journal register Excel export failed.");
    } finally {
      setExporting(false);
    }
  };

  const resultTotals = <>
      <span><strong>{(q.data?.total_items ?? 0).toLocaleString("id-ID")}</strong> journals</span>
      <span title={`This page: ${formatAmount(visibleTotals.debit)}`}>Debit <strong>{filteredJournalTotals ? formatAmount(filteredJournalTotals.debit) : "—"}</strong></span>
      <span title={`This page: ${formatAmount(visibleTotals.credit)}`}>Credit <strong>{filteredJournalTotals ? formatAmount(filteredJournalTotals.credit) : "—"}</strong></span>
      <span className={hasDifference ? "text-red-700" : ""}>Diff <strong>{filteredDifference === null ? "—" : formatAmount(filteredDifference)}</strong>{hasDifference && <AlertTriangle className="ml-1 inline text-red-600" size={12}/>}</span>
      {hasDifference && <button type="button" className="font-semibold text-red-700 underline underline-offset-2" onClick={() => { setBalanceState("UNBALANCED"); setShowFilters(true); setPage(1); }}>Review unbalanced</button>}
  </>;

  return <DataWorkspace area="Accounting" className="journal-register-workspace data-first">
    <div className="df-toolbar print:hidden" aria-label="Journal register toolbar">
      <select aria-label="Journal view" className="df-field" value={view} onChange={(event) => {
        setView(event.target.value === "lines" ? "lines" : "register");
        setSelected([]);
      }}>
        <option value="register">Journal Register</option>
        <option value="lines">Journal Lines</option>
      </select>
      <input className="df-search" placeholder="Journal no., document, or description" aria-label="Find a journal" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      <input type="month" aria-label="Journal period" className="df-field" value={selectedMonth} onChange={e => changeMonth(e.target.value)} />
      <select aria-label="Journal status" className="df-field" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option><option value="DRAFT">Draft</option><option value="POSTED">Posted</option><option value="VOID">Void</option></select>
      <select aria-label="Source type" className="df-field" value={referenceType} onChange={e=>{setReferenceType(e.target.value);setPage(1);}}><option value="">All sources</option>{Array.from(new Set<string>([...(q.data?.reference_types??[]),...(referenceType?[referenceType]:[])])).map(value=><option key={value} value={value}>{value.replaceAll("_"," ")}</option>)}</select>
      <select aria-label="Journal business unit" className="df-field" value={filterUnitId ?? "all"} disabled={scope.data?.location_locked} onChange={e => { const value = e.target.value; setFilterUnitId(value === "all" ? undefined : Number(value)); setFilterLocationId(undefined); setFilterDepartmentId(undefined); setPage(1); }}>
        {!scope.data?.location_locked && <option value="all">All units</option>}
        {scope.data?.units.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" aria-expanded={showFilters} onClick={() => setShowFilters(value => !value)}><SlidersHorizontal size={14}/> Filters{advancedFilterCount ? ` (${advancedFilterCount})` : ""}</Button>
      <div className="ml-auto flex items-center gap-1">
        <ExportButton scope="filtered" format="excel" label="Excel" disabled={!scopeReady || exporting} loading={exporting} onClick={exportRegister} />
        <PrintPreviewButton src={printSrc} title="Journal Register" ariaLabel="Preview journal register" label="Print" note={GENERIC_REPORT_PRINT_NOTE} />
        <WorkspaceFullscreenButton />
        <Button variant="outline" size="sm" onClick={() => setBulkImportOpen(true)}>Import</Button>
        <Button size="sm" disabled={!scopeReady} onClick={openCreate}>+ New Journal</Button>
      </div>
    </div>
    {scope.isError && <p role="alert" className="text-xs text-red-700">Journal location scope could not be loaded.</p>}
    {activeChips.length > 0 && <div className="df-chips print:hidden" aria-label="Active filters">{activeChips.map(chip => <span key={chip} className="df-chip">{chip}</span>)}<button type="button" className="text-[11px] font-medium text-emerald-800 hover:underline" onClick={clearJournalFilters}>Clear all</button></div>}
    {showFilters && <Card className="df-filters print:hidden p-2">
      <div className="grid gap-2 md:grid-cols-4">
        <label className="text-xs">From Date<input aria-label="From Date" className="mt-1 h-7 w-full rounded border px-2" type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setPage(1);}}/></label>
        <label className="text-xs">To Date<input aria-label="To Date" className="mt-1 h-7 w-full rounded border px-2" type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setPage(1);}}/></label>
        <label className="text-xs">Balance<select aria-label="Journal balance" className="mt-1 h-7 w-full rounded border px-2" value={balanceState} onChange={e=>{setBalanceState(e.target.value);setPage(1);}}><option value="ALL">All</option><option value="BALANCED">Balanced</option><option value="UNBALANCED">Unbalanced</option></select></label>
        <label className="text-xs">Difference amount<input aria-label="Difference amount" className="mt-1 h-7 w-full rounded border px-2 text-right" type="number" min="0" step="0.01" placeholder="Any difference" value={differenceAmount} onChange={e=>{setDifferenceAmount(e.target.value);setPage(1);}}/></label>
        <SearchableSelect label="Account" value={filterAccountId} placeholder="Account code or name..." options={(filterAccounts.data??[]).map(row=>({id:row.id,label:`${row.account_code} — ${row.account_name}`}))} onChange={id=>{setFilterAccountId(id);setPage(1);}}/>
        <SearchableSelect label="Department" value={filterDepartmentId} placeholder="Department name..." options={(filterDepartments.data??[]).map(row=>({id:row.id,label:row.name}))} onChange={id=>{setFilterDepartmentId(id);setPage(1);}}/>
        <SearchableSelect label="Location" value={filterLocationId} disabled={scope.isLoading || scope.data?.location_locked} placeholder={filterLocations.isLoading ? "Loading locations..." : "Type location code or name..."} options={filterLocationOptions} onChange={(id) => { setFilterLocationId(id); setFilterDepartmentId(undefined); setPage(1); }} />
        <SearchableSelect label="Supplier" value={filterSupplierId} disabled={filterSuppliers.isLoading} placeholder={filterSuppliers.isLoading ? "Loading suppliers..." : "Type supplier code or name..."} options={filterSupplierOptions} onChange={(id) => { setFilterSupplierId(id); setPage(1); }} />
      </div>
    </Card>}
    {showLines && <div className="df-statusbar print:hidden" aria-label="Journal Lines totals">
      {resultTotals}
      {!q.isLoading && !q.isError && <span><strong>{pageLineCount.toLocaleString("id-ID")}</strong> lines on this page</span>}
      {filterAccountId && <span title="The account filter selects journals containing that account. Every line of a matching journal is shown.">All lines of matching journals</span>}
      <span className="df-spacer" />
      <span>IDR</span>
    </div>}
    <Card className="workspace-data overflow-hidden p-0">
      {!showLines && canBulkManage && selectedRows.length > 0 && <div role="toolbar" aria-label="Selected journal actions" className="df-chips border-b border-emerald-200 bg-emerald-50 px-2 py-1 print:hidden">
        <span className="font-semibold text-emerald-900">{selectedRows.length} selected</span>
        <Button size="sm" disabled={bulkLifecycle.isPending || bulkCandidates("post").length === 0} loading={bulkLifecycle.isPending} onClick={() => runBulk("post")}>Post ({bulkCandidates("post").length})</Button>
        <Button size="sm" variant="outline" disabled={bulkLifecycle.isPending || bulkCandidates("unpost").length === 0} loading={bulkLifecycle.isPending} onClick={() => runBulk("unpost")}>Unpost ({bulkCandidates("unpost").length})</Button>
        <button type="button" className="ml-auto font-medium text-emerald-800 hover:underline" onClick={() => setSelected([])}>Clear</button>
      </div>}
      {showLines ? (
        <JournalLinesTable journals={visibleRows} loading={(!scopeReady && !scope.isError) || q.isLoading} error={scope.isError || q.isError} unitNames={unitNames}
          onView={(journal, trigger) => { previewTrigger.current = trigger; setPreviewId(journal.id); }} />
      ) : <JournalRegisterTable
        rows={visibleRows} loading={q.isLoading} error={q.isError} selectedIds={selected}
        allPageSelected={allVisibleSelected} onTogglePage={toggleAllVisible}
        onToggleRow={(id) => setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])}
        onView={openJournal} onCopy={(id) => copy.mutate(id)}
        onPost={(id) => lifecycle.mutate({ id, action: "post" })}
        onUnpost={(id) => lifecycle.mutate({ id, action: "unpost" })}
        onVoidPayment={(row) => { if (window.confirm(`Void payment ${row.reference_number} and its draft journal ${row.journal_number}? This releases the invoice reservation and keeps both records as VOID.`)) voidSourcePayment.mutate(row.reference_id); }}
        actionPending={copy.isPending || lifecycle.isPending || voidSourcePayment.isPending}
      />}
    </Card>
    <div className="df-statusbar print:hidden" aria-label={showLines ? "Journal Lines pagination" : "Journal register status"}>
      {!showLines && resultTotals}
      <span className="df-spacer" />
      <label>{showLines ? "Journals per page" : "Rows"} <select className="ml-1 rounded border border-slate-300 bg-white px-1" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}><option value={50}>50</option><option value={100}>100</option></select></label>
      <span>Page {page} / {Math.max(q.data?.total_pages ?? 0, 1)}</span>
      <Button size="sm" variant="outline" disabled={!q.data?.has_previous} onClick={() => setPage(page - 1)}>‹</Button>
      <Button size="sm" variant="outline" disabled={!q.data?.has_next} onClick={() => setPage(page + 1)}>›</Button>
    </div>

    <JournalBulkImportDialog open={bulkImportOpen} onOpenChange={setBulkImportOpen} onImported={refreshFinance} />

    {showLines && previewJournal && (
      <JournalLinesPreview journal={previewJournal} onOpenJournal={openJournal} onClose={() => {
        setPreviewId(undefined);
        window.requestAnimationFrame(() => previewTrigger.current?.focus());
      }} />
    )}
    <Dialog open={open} onOpenChange={next => { if (!save.isPending) setOpen(next); }}><DialogContent className="max-w-6xl max-h-[92vh]"><DialogHeader className="py-3"><DialogTitle>{copiedFromId ? "Copy Journal Entry" : "Create Journal Entry"}</DialogTitle></DialogHeader><DialogBody className="space-y-3 overflow-y-auto py-3">
      <div className="grid gap-x-3 gap-y-2 md:grid-cols-3">
        <label className="text-sm font-medium">Posting Date<Input className="mt-1" type="date" data-accounting-date="true" value={postingDate} onChange={(e) => setPostingDate(e.target.value)} /></label>
        <label className="text-sm font-medium">Document Number<Input className="mt-1" placeholder="PAYROLL-2026-08" value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} /></label>
        <label className="text-sm font-medium">Description<Input className="mt-1" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <SearchableSelect label="Business Unit" required value={businessUnitId} placeholder="Type business unit..." options={buOptions} onChange={changeBusinessUnit}/>
        <SearchableSelect label="Work Location" required value={locationId} disabled={!businessUnitId} placeholder="Type location..." options={locationOptions} onChange={value => { setLocationId(value); setDepartmentId(undefined); }}/>
        <SearchableSelect label="Default Department" value={departmentId} disabled={!locationId || departments.isLoading} placeholder={locationId ? "Select department (optional)..." : "Select location first..."} options={departmentOptions} onChange={setDepartmentId}/>
      </div>
      <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">One journal header covers all lines. Unit and location apply to the journal; department can vary per line.</div>
      <div className="max-h-[42vh] overflow-auto rounded-lg border"><table className="min-w-[1050px] w-full table-fixed text-sm"><thead className="sticky top-0 z-10 bg-slate-50"><tr><th className="w-[28%] px-2 py-2 text-left">Account</th><th className="w-[20%] px-2 py-2 text-left">Department</th><th className="w-[24%] px-2 py-2 text-left">Line Description</th><th className="w-[14%] px-2 py-2 text-right">Debit</th><th className="w-[14%] px-2 py-2 text-right">Credit</th><th className="w-[8%]" /></tr></thead><tbody>{lines.map((line, index) => <tr key={index} className="border-t"><td className="px-1.5 py-1"><SearchableSelect value={line.account_id || undefined} placeholder="Type account code or name..." options={accountOptions} maxOptions={1000} onChange={(value)=>updateLine(index,{account_id:value??0})}/></td><td className="px-1.5 py-1"><SearchableSelect value={line.department_id ?? undefined} placeholder={line.department_id === null ? "No department" : departmentId ? `Default: ${departments.data?.find(item => item.id === departmentId)?.name ?? "Department"}` : "Department (optional)"} disabled={!locationId || departments.isLoading} options={departmentOptions} onChange={value => updateLine(index,{department_id:value ?? null})}/></td><td className="px-1.5 py-1"><Input value={line.description} onChange={(e) => updateLine(index, { description: e.target.value })} /></td><td className="px-1.5 py-1"><CurrencyInput value={line.debit} onValueChange={(value) => updateLine(index, { debit: value, credit: value > 0 ? 0 : line.credit })} /></td><td className="px-1.5 py-1"><CurrencyInput value={line.credit} onValueChange={(value) => updateLine(index, { credit: value, debit: value > 0 ? 0 : line.debit })} /></td><td className="px-1.5 py-1"><Button type="button" size="xs" variant="danger" disabled={lines.length <= 1} onClick={() => setLines(lines.filter((_, i) => i !== index))}>Remove</Button></td></tr>)}</tbody></table></div>
      <div className="flex items-center justify-between gap-3"><Button type="button" size="sm" variant="outline" onClick={() => setLines([...lines, blankLine()])}>Add Line</Button><div className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2 text-xs ${balanced ? "bg-emerald-50" : "bg-amber-50"}`}><span>1 journal · {validLines.length} lines</span><span>Debit: <strong>{formatMoney(totals.debit)}</strong></span><span>Credit: <strong>{formatMoney(totals.credit)}</strong></span><span>Difference: <strong>{formatMoney(Math.abs(totals.debit - totals.credit))}</strong></span></div></div>
    </DialogBody><DialogFooter><FormRecoveryActions failed={recovery.failed} disabled={save.isPending} onDiscard={discardInput} /><Button variant="outline" disabled={save.isPending} onClick={() => setOpen(false)}>Close</Button><Button loading={save.isPending} disabled={!valid} onClick={createJournalEntry}>Create Draft Journal</Button></DialogFooter></DialogContent></Dialog>
  </DataWorkspace>;
}

