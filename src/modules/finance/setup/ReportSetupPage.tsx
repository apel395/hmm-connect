import { useEffect, useMemo, useState } from "react";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/api/client";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/ui/Button";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import { FORM_UI } from "@/config/formUi";
import { useSearchParams } from "react-router-dom";
import { apiErrorMessage } from "@/utils/apiError";

type Account = { id: number; code: string; name: string; type: string; normal_balance: string; parent_id: number | null; is_posting: boolean };
type LayoutGroup = { key: string; label: string; categories: string[] };
type ProfitLossLayout = { labels: Record<string, string>; groups: LayoutGroup[]; hidden: string[]; order: string[] };
type Setup = {
  statistic_accounts?: Record<string, number>;
  effective_statistic_accounts?: Record<string, number>;
  statistic_options?: Record<string, { label: string; default_code: string | null; kind: string }>;
  profit_loss_categories?: Record<number, string>;
  category_options?: Record<string, string>;
  profit_loss_layout?: ProfitLossLayout;
  profit_loss_layout_defaults?: ProfitLossLayout;
  accounts: Account[];
  settings: { report_type: string; selected_account_ids: number[] | null; header_only: boolean }[];
  current_year_earnings_account_id: number | null;
};

const controlClass = `${FORM_UI.density[FORM_UI.defaultDensity].control} rounded border`;
const DEFAULT_ORDER = ["REVENUE", "COST_OF_REVENUE", "OPERATING_PAYROLL", "OPERATING_EXPENSE", "GOI", "OVERHEAD_PAYROLL", "OVERHEAD_EXPENSE", "GOP", "NONOPERATING_INCOME", "UNDER_EXPENSE", "TOTAL_DEDUCTIONS", "NOP"];
const SUBTOTAL_KEYS = new Set(["GOI", "GOP", "TOTAL_DEDUCTIONS", "NOP"]);
const CATEGORY_KEYS = DEFAULT_ORDER.filter(key => !SUBTOTAL_KEYS.has(key));
const LABEL_KEYS = [...DEFAULT_ORDER, "UNCLASSIFIED"];
const FALLBACK_LABELS: Record<string, string> = {
  REVENUE: "Revenue", COST_OF_REVENUE: "Cost of Revenue",
  OPERATING_PAYROLL: "Operating Payroll", OPERATING_EXPENSE: "Operating Expenses",
  OVERHEAD_PAYROLL: "Overhead Payroll", OVERHEAD_EXPENSE: "Overhead Expenses",
  NONOPERATING_INCOME: "Non-operating Income", UNDER_EXPENSE: "Other Expenses",
  UNCLASSIFIED: "Unclassified Expenses", GOI: "Gross Operating Income",
  GOP: "Gross Operating Profit", NOP: "Net Operating Profit", TOTAL_DEDUCTIONS: "Total Deductions",
};
const FALLBACK_LAYOUT: ProfitLossLayout = { labels: FALLBACK_LABELS, groups: [], hidden: [], order: DEFAULT_ORDER };

export default function ReportSetupPage() {
  const [search] = useSearchParams();
  const [kind, setKind] = useState(search.get("layout") === "BALANCE_SHEET" ? "BALANCE_SHEET" : "PROFIT_LOSS");
  const query = useQuery({ queryKey: ["financial-report-setup"], queryFn: async () => (await api.get<Setup>("/financial-reports/setup")).data });
  useEffect(() => {
    if (search.get("layout") !== "PROFIT_LOSS" || !query.data) return;
    document.getElementById("report-layout")?.scrollIntoView({ block: "start" });
  }, [search, query.data]);
  const kindLabel = kind === "PROFIT_LOSS" ? "Profit & Loss" : "Balance Sheet";
  return (
    <DataWorkspace area="Finance"><div className="space-y-2">
      <PageHeader title="Report Setup" actions={<select aria-label="Report type" className={controlClass} value={kind} onChange={event => setKind(event.target.value)}><option value="PROFIT_LOSS">Profit &amp; Loss</option><option value="BALANCE_SHEET">Balance Sheet</option></select>} />
      <p className={FORM_UI.helpText}>Scope: finance-wide chart-of-accounts mappings for {kindLabel}. Report setup applies to every location and department.</p>
      {query.isLoading
        ? <Loading message="Loading accounts…" />
        : query.isError
          ? <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700"><p>Report setup could not be loaded.</p><p>{apiErrorMessage(query.error, "Please try again.")}</p></div>
          : query.data
            ? <SetupForm key={kind} kind={kind} setup={query.data} />
            : <Empty title="Report setup is unavailable." description="No chart-of-accounts configuration was returned for this workspace." />}
    </div></DataWorkspace>
  );
}

function SetupForm({ kind, setup }: { kind: string; setup: Setup }) {
  const saved = setup.settings.find(value => value.report_type === kind);
  const [selected, setSelected] = useState<number[] | null>(saved?.selected_account_ids ?? null);
  const [headerOnly, setHeaderOnly] = useState(saved?.header_only ?? false);
  const [earnings, setEarnings] = useState(String(setup.current_year_earnings_account_id ?? ""));
  const [categories, setCategories] = useState<Record<number, string>>(setup.profit_loss_categories ?? {});
  const [statisticAccounts, setStatisticAccounts] = useState<Record<string, number>>(setup.statistic_accounts ?? {});
  const [search, setSearch] = useState("");
  const layoutDefaults = useMemo(() => ({ ...FALLBACK_LAYOUT, ...(setup.profit_loss_layout_defaults ?? {}), labels: { ...FALLBACK_LABELS, ...(setup.profit_loss_layout_defaults?.labels ?? {}) } }), [setup.profit_loss_layout_defaults]);
  const [layout, setLayout] = useState<ProfitLossLayout>(() => {
    const source = setup.profit_loss_layout ?? setup.profit_loss_layout_defaults ?? layoutDefaults;
    return {
      labels: { ...layoutDefaults.labels, ...(source.labels ?? {}) },
      groups: (source.groups ?? []).map(group => ({ ...group, categories: [...group.categories] })),
      hidden: [...(source.hidden ?? [])],
      order: source.order?.length ? [...source.order] : [...DEFAULT_ORDER],
    };
  });
  const queryClient = useQueryClient();
  const accounts = useMemo(() => setup.accounts.filter(a => (kind === "PROFIT_LOSS" ? ["REVENUE", "INCOME", "EXPENSE"] : ["ASSET", "LIABILITY", "EQUITY"]).includes(a.type)), [kind, setup.accounts]);
  const ids = selected ?? accounts.filter(a => a.is_posting).map(a => a.id);
  const descendants = (account: Account) => {
    if (["REVENUE", "INCOME"].includes(account.type)) return accounts.filter(a => ["REVENUE", "INCOME"].includes(a.type) && a.is_posting).map(a => a.id);
    const found: number[] = [];
    const visit = (current: Account, seen = new Set<number>()) => {
      if (seen.has(current.id)) return;
      seen.add(current.id);
      if (current.is_posting) found.push(current.id);
      accounts.filter(a => a.parent_id === current.id).forEach(child => visit(child, seen));
    };
    visit(account);
    return found;
  };
  const layoutValid = kind !== "PROFIT_LOSS" || layout.groups.every(group => group.categories.length > 0 && group.label.trim().length > 0);
  const save = useMutation({
    mutationFn: async () => api.put(`/financial-reports/setup/${kind}`, {
      statistic_accounts: kind === "PROFIT_LOSS" ? statisticAccounts : undefined,
      profit_loss_categories: kind === "PROFIT_LOSS" ? categories : undefined,
      profit_loss_layout: kind === "PROFIT_LOSS" ? layout : undefined,
      selected_account_ids: selected,
      header_only: headerOnly,
      current_year_earnings_account_id: Number(earnings) || null,
    }),
    onSuccess: () => {
      toast.success("Report setup saved");
      queryClient.invalidateQueries({ queryKey: ["financial-report-setup"] });
      queryClient.invalidateQueries({ queryKey: ["financial-report-comparison"] });
    },
    onError: (error: unknown) => toast.error(apiErrorMessage(error, "Report setup could not be saved")),
  });
  const effectiveLabel = (key: string) => layout.labels[key]?.trim() || layoutDefaults.labels[key] || FALLBACK_LABELS[key] || key.replaceAll("_", " ");
  const setLabel = (key: string, value: string) => setLayout(current => ({ ...current, labels: { ...current.labels, [key]: value } }));
  const toggleHidden = (code: string) => setLayout(current => ({
    ...current,
    hidden: current.hidden.includes(code) ? current.hidden.filter(value => value !== code) : [...current.hidden, code],
  }));
  const addGroup = () => setLayout(current => {
    const keys = new Set(current.groups.map(group => group.key));
    let index = current.groups.length + 1;
    while (keys.has(`GROUP_${index}`)) index += 1;
    const key = `GROUP_${index}`;
    return { ...current, groups: [...current.groups, { key, label: "New group", categories: [] }], order: [...current.order, `GROUP:${key}`] };
  });
  const updateGroup = (key: string, patch: Partial<LayoutGroup>) => setLayout(current => ({ ...current, groups: current.groups.map(group => group.key === key ? { ...group, ...patch } : group) }));
  const removeGroup = (key: string) => setLayout(current => ({
    ...current,
    groups: current.groups.filter(group => group.key !== key),
    order: current.order.filter(entry => entry !== `GROUP:${key}`),
  }));
  const toggleGroupCategory = (groupKey: string, code: string) => setLayout(current => ({
    ...current,
    groups: current.groups.map(group => {
      if (group.key === groupKey) {
        const has = group.categories.includes(code);
        return { ...group, categories: has ? group.categories.filter(value => value !== code) : [...group.categories, code] };
      }
      return { ...group, categories: group.categories.filter(value => value !== code) };
    }),
  }));
  const groupedCategories = new Set(layout.groups.flatMap(group => group.categories));
  const displayOrder = layout.order.filter(entry => {
    if (entry.startsWith("GROUP:")) return layout.groups.some(group => `GROUP:${group.key}` === entry);
    return !groupedCategories.has(entry);
  });
  const moveBlock = (entry: string, direction: -1 | 1) => setLayout(current => {
    const visible = current.order.filter(item => {
      if (item.startsWith("GROUP:")) return current.groups.some(group => `GROUP:${group.key}` === item);
      return !current.groups.some(group => group.categories.includes(item));
    });
    const visibleIndex = visible.indexOf(entry);
    const swapEntry = visible[visibleIndex + direction];
    if (visibleIndex < 0 || !swapEntry) return current;
    const order = [...current.order];
    const currentIndex = order.indexOf(entry);
    const targetIndex = order.indexOf(swapEntry);
    [order[currentIndex], order[targetIndex]] = [order[targetIndex], order[currentIndex]];
    return { ...current, order };
  });
  const resetLayout = () => setLayout({ labels: { ...layoutDefaults.labels }, groups: [], hidden: [], order: [...DEFAULT_ORDER] });
  const blockLabel = (entry: string) => {
    if (entry.startsWith("GROUP:")) {
      const key = entry.slice(6);
      return layout.groups.find(group => group.key === key)?.label || "New group";
    }
    return effectiveLabel(entry);
  };
  const shown = accounts.filter(account => `${account.code} ${account.name}`.toLowerCase().includes(search.toLowerCase()));
  return <form className="space-y-2" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
    <div className="flex flex-wrap items-center gap-2 text-xs"><input aria-label="Search report accounts" className={controlClass} placeholder="Search accounts" value={search} onChange={event => setSearch(event.target.value)} />
      <Button size="sm" variant="outline" type="button" onClick={() => setSelected(null)}>Select all</Button><Button size="sm" variant="outline" type="button" onClick={() => setSelected([])}>Clear</Button>
      <label className="flex items-center gap-1"><input type="checkbox" checked={headerOnly} onChange={event => setHeaderOnly(event.target.checked)} />KAP: account headers only</label>
      <label>Current-year earnings <select aria-label="Current-year earnings account" className={controlClass} value={earnings} onChange={event => setEarnings(event.target.value)}><option value="">Select account</option>{setup.accounts.filter(a => a.type === "EQUITY" && a.normal_balance === "CREDIT" && a.is_posting).map(a => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
      <Button size="sm" type="submit" disabled={save.isPending || !layoutValid} title={!layoutValid ? "Each parent group needs a label and at least one category" : undefined}>Save</Button>
      {!layoutValid && <span className="text-rose-700">Each parent group needs a label and at least one category.</span>}
    </div>
    {kind === "PROFIT_LOSS" && <details id="report-layout" open className="rounded border bg-white p-2 text-xs">
      <summary className="cursor-pointer font-medium">Report layout (presentation only)</summary>
      <p className="mt-1 text-slate-600">Customize section titles, parent groups, order and visibility for every Profit &amp; Loss view, print and Excel export. Accounting totals, ledger postings and the canonical GOI / GOP / NOP calculations are not changed.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" type="button" onClick={addGroup}>Add parent group</Button>
        <Button size="sm" variant="outline" type="button" onClick={resetLayout}>Reset layout to defaults</Button>
      </div>
      {layout.groups.length > 0 && <div className="mt-3 space-y-2">
        <h3 className="font-semibold">Parent groups</h3>
        {layout.groups.map(group => <div key={group.key} className="rounded border border-slate-200 p-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 font-medium">Group title<input aria-label={`Group title for ${group.key}`} className={`${controlClass} min-w-44`} value={group.label} onChange={event => updateGroup(group.key, { label: event.target.value })} /></label>
            <span className="text-slate-500">Key: {group.key}</span>
            <Button size="xs" variant="outline" type="button" onClick={() => removeGroup(group.key)}>Remove</Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
            {CATEGORY_KEYS.map(code => <label key={code} className="flex items-center gap-1"><input type="checkbox" checked={group.categories.includes(code)} onChange={() => toggleGroupCategory(group.key, code)} />{effectiveLabel(code)}</label>)}
          </div>
        </div>)}
      </div>}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div>
          <h3 className="font-semibold">Section titles and visibility</h3>
          <div className="mt-1 max-h-72 overflow-auto rounded border"><table className="w-full text-xs"><thead className="sticky top-0 bg-slate-100"><tr><th className="p-1 text-left">Section</th><th className="p-1 text-left">Custom title</th><th className="p-1 text-left">Show</th></tr></thead><tbody>{LABEL_KEYS.map(key => <tr key={key} className="border-b"><td className="p-1"><span className="font-medium">{effectiveLabel(key)}</span><span className="ml-1 text-slate-400">({key})</span></td><td className="p-1"><div className="flex items-center gap-1"><input aria-label={`Section title for ${key}`} className={`${controlClass} w-full min-w-32`} placeholder={layoutDefaults.labels[key] ?? FALLBACK_LABELS[key] ?? key} value={layout.labels[key] ?? ""} onChange={event => setLabel(key, event.target.value)} />{layout.labels[key]?.trim() ? <Button size="xs" variant="outline" type="button" aria-label={`Reset title for ${key}`} onClick={() => setLabel(key, "")}>Default</Button> : null}</div></td><td className="p-1">{CATEGORY_KEYS.includes(key) ? <input aria-label={`Show ${key}`} type="checkbox" checked={!layout.hidden.includes(key)} onChange={() => toggleHidden(key)} /> : <span className="text-slate-400">Always</span>}</td></tr>)}</tbody></table></div>
        </div>
        <div>
          <h3 className="font-semibold">Display order</h3>
          <p className="text-slate-500">Subtotals stay after their component sections; GOI, GOP and NOP calculations remain unchanged.</p>
          <ol className="mt-1 max-h-72 space-y-1 overflow-auto rounded border p-1">{displayOrder.map((entry, index) => <li key={entry} className="flex items-center gap-1 rounded border border-slate-100 px-1 py-0.5"><span className="w-5 text-right text-slate-400">{index + 1}.</span><span className="min-w-0 flex-1 truncate">{blockLabel(entry)}{entry.startsWith("GROUP:") ? " (parent group)" : ""}</span><Button size="xs" variant="outline" type="button" aria-label={`Move ${blockLabel(entry)} up`} disabled={index === 0} onClick={() => moveBlock(entry, -1)}>↑</Button><Button size="xs" variant="outline" type="button" aria-label={`Move ${blockLabel(entry)} down`} disabled={index === displayOrder.length - 1} onClick={() => moveBlock(entry, 1)}>↓</Button></li>)}</ol>
        </div>
      </div>
    </details>}
    {kind === "PROFIT_LOSS" && <details className="rounded border bg-white p-2 text-xs"><summary className="cursor-pointer font-medium">Statistics and ADR sources</summary><div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{Object.entries(setup.statistic_options ?? {}).map(([key, option]) => {
      const effective = setup.accounts.find(a => a.id === setup.effective_statistic_accounts?.[key]);
      const choices = setup.accounts.filter(a => option.kind === "financial" ? ["REVENUE", "INCOME"].includes(a.type) : a.type === "STATISTIC" && a.code !== "900" && !setup.accounts.some(child => child.parent_id === a.id));
      return <label key={key} className="grid gap-1">{option.label}<select aria-label={`${option.label} source`} className={`${controlClass} min-w-0`} value={statisticAccounts[key] ?? ""} onChange={event => { const next = { ...statisticAccounts }; if (event.target.value) next[key] = Number(event.target.value); else delete next[key]; setStatisticAccounts(next); }}><option value="">{option.default_code ? `Automatic: ${option.default_code}${effective ? ` ${effective.name}` : ""}` : "Not configured"}</option>{choices.map(a => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>;
    })}</div><p className="mt-2 text-slate-500">Enter quantities in Statistics for the selected month and location. Use room-nights for room counts. Select paid room nights sold for ADR; use Room Occupied only when it excludes complimentary rooms. Bookkeeping Rate uses the latest recorded rate and its currency-pair unit.</p></details>}
    {shown.length === 0
      ? <Empty title="No accounts match this scope." description="Clear the search or choose another report type to see accounts." />
      : <div className="max-h-[70vh] overflow-auto rounded border"><table className="w-full whitespace-nowrap text-xs"><thead className="sticky top-0 bg-slate-100"><tr><th className="w-10 p-1.5">Show</th><th className="p-1.5 text-left">Account</th><th className="p-1.5 text-left">Name</th><th className="p-1.5 text-left">Type</th>{kind === "PROFIT_LOSS" && <th className="p-1.5 text-left">Report category</th>}</tr></thead><tbody>{shown.map(account => {
        const children = descendants(account);
        const checked = children.length > 0 && children.every(id => ids.includes(id));
        return <tr key={account.id} className={`border-b ${!account.is_posting ? "bg-slate-50 font-semibold" : ""}`}><td className="p-1 text-center"><input aria-label={`Show ${account.code} ${account.name}`} type="checkbox" disabled={!children.length} checked={checked} onChange={event => setSelected(event.target.checked ? [...new Set([...ids, ...children])] : ids.filter(id => !children.includes(id)))} /></td><td className="p-1">{account.code}</td><td className="p-1">{account.name}</td><td className="p-1">{account.type}</td>{kind === "PROFIT_LOSS" && <td className="p-1">{account.is_posting && account.type === "EXPENSE" ? <select aria-label={`Report category for ${account.name}`} className={controlClass} value={categories[account.id] ?? ""} onChange={event => { const next = { ...categories }; if (event.target.value) next[account.id] = event.target.value; else delete next[account.id]; setCategories(next); }}><option value="">Existing COA classification</option>{Object.entries(setup.category_options ?? {}).filter(([key]) => !["REVENUE", "NONOPERATING_INCOME"].includes(key)).map(([key]) => <option key={key} value={key}>{effectiveLabel(key)}</option>)}</select> : "—"}</td>}</tr>;
      })}</tbody></table></div>}
  </form>;
}
