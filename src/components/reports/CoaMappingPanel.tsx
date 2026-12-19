import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import api from "@/api/client";
import Button from "@/components/ui/Button";
import { apiErrorMessage } from "@/utils/apiError";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import type { AccountLookup } from "@/modules/master/chart-of-accounts/types";

type ReportKind = "PROFIT_LOSS" | "BALANCE_SHEET";
type Mode = "classification" | "posting";

type SetupAccount = { id: number; code: string; name: string; type: string; normal_balance: string; parent_id: number | null; is_posting: boolean };
type Setup = {
  effective_statistic_accounts?: Record<string, number>;
  profit_loss_categories?: Record<number, string>;
  category_options?: Record<string, string>;
  accounts: SetupAccount[];
  settings: { report_type: string; selected_account_ids: number[] | null; header_only: boolean }[];
  current_year_earnings_account_id: number | null;
};

type Treatment = "STOCK" | "DIRECT_USE" | "FIXED_ASSET" | "NON_STOCK" | "PER_RECEIPT" | "REVIEW_REQUIRED";
type Rule = {
  id: number | null;
  inventory_treatment: Treatment | null;
  expense_account: AccountLookup | null;
  inventory_account: AccountLookup | null;
  asset_account: AccountLookup | null;
  is_active: boolean;
  notes: string | null;
};
type CategoryGroup = { id: number; code: string; name: string; usage_count: number; rule: Rule; subgroups: { id: number; code: string; name: string; usage_count: number; rule: Rule }[] };
type CategoryResponse = { groups: CategoryGroup[] };

const TREATMENTS: { value: Treatment; label: string }[] = [
  { value: "PER_RECEIPT", label: "Choose per receipt" },
  { value: "DIRECT_USE", label: "Direct use" },
  { value: "STOCK", label: "Warehouse stock" },
  { value: "FIXED_ASSET", label: "Fixed asset" },
  { value: "NON_STOCK", label: "Non-stock" },
  { value: "REVIEW_REQUIRED", label: "Review required" },
];

const control = "h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs";

export interface CoaMappingPanelProps {
  open: boolean;
  onClose: () => void;
  mode?: Mode;
  kind?: ReportKind;
  selectedAccountId?: number | null;
  selectedAccountLabel?: string;
  canManage?: boolean;
  onSaved?: () => void;
}

export default function CoaMappingPanel({
  open,
  onClose,
  mode = "classification",
  kind = "PROFIT_LOSS",
  selectedAccountId = null,
  selectedAccountLabel,
  canManage = false,
  onSaved,
}: CoaMappingPanelProps) {
  const queryClient = useQueryClient();
  const [activeMode, setActiveMode] = useState<Mode>(mode);
  useEffect(() => { if (open) setActiveMode(mode); }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const setup = useQuery({
    queryKey: ["financial-report-setup"],
    queryFn: async () => (await api.get<Setup>("/financial-reports/setup")).data,
    enabled: open && canManage && activeMode === "classification",
  });
  const categories = useQuery({
    queryKey: ["item-category-accounts"],
    queryFn: async () => {
      const [response, accounts] = await Promise.all([
        api.get<CategoryResponse>("/accounting/category-accounts"),
        getAllAccountLookup({ is_active: true, is_posting: true }),
      ]);
      return { groups: response.data.groups, accounts };
    },
    enabled: open && canManage && activeMode === "posting",
  });

  // Report classification state
  const reportAccounts = useMemo(
    () => (setup.data?.accounts ?? []).filter((account) => kind === "PROFIT_LOSS" ? ["REVENUE", "INCOME", "EXPENSE"].includes(account.type) : ["ASSET", "LIABILITY", "EQUITY"].includes(account.type)),
    [setup.data, kind],
  );
  const [accountId, setAccountId] = useState<number | null>(selectedAccountId);
  useEffect(() => { if (open) setAccountId(selectedAccountId ?? null); }, [open, selectedAccountId]);
  const selectedAccount = setup.data?.accounts.find((account) => account.id === accountId) ?? null;
  const savedSetting = setup.data?.settings.find((row) => row.report_type === kind);
  const currentCategory = accountId != null ? setup.data?.profit_loss_categories?.[accountId] ?? "" : "";
  const categoryLabel = (code: string) => setup.data?.category_options?.[code] ?? code.replaceAll("_", " ");
  const categoryChoices = Object.entries(setup.data?.category_options ?? {}).filter(([key]) => !["REVENUE", "NONOPERATING_INCOME"].includes(key));
  const isSelectedForReport = (() => {
    if (kind !== "BALANCE_SHEET" || !setup.data) return true;
    if (savedSetting?.selected_account_ids == null) return reportAccounts.some((account) => account.is_posting);
    return savedSetting.selected_account_ids.includes(accountId ?? -1);
  })();
  const [proposedCategory, setProposedCategory] = useState(currentCategory);
  const [proposedIncluded, setProposedIncluded] = useState(isSelectedForReport);
  useEffect(() => {
    setProposedCategory(currentCategory);
    setProposedIncluded(isSelectedForReport);
  }, [accountId, currentCategory, isSelectedForReport, kind]);

  const classificationChanged = kind === "PROFIT_LOSS"
    ? proposedCategory !== currentCategory
    : proposedIncluded !== isSelectedForReport;

  const saveClassification = useMutation({
    mutationFn: async () => {
      if (!setup.data || accountId == null) throw new Error("Select an account first");
      if (kind === "PROFIT_LOSS") {
        if (selectedAccount?.type !== "EXPENSE") throw new Error("P&L category mapping applies to expense accounts");
        const next = { ...(setup.data.profit_loss_categories ?? {}) };
        if (proposedCategory) next[accountId] = proposedCategory;
        else delete next[accountId];
        return api.put("/financial-reports/setup/PROFIT_LOSS", {
          selected_account_ids: savedSetting?.selected_account_ids ?? null,
          header_only: savedSetting?.header_only ?? false,
          profit_loss_categories: next,
          current_year_earnings_account_id: setup.data.current_year_earnings_account_id,
        });
      }
      const postingIds = reportAccounts.filter((account) => account.is_posting).map((account) => account.id);
      const base = savedSetting?.selected_account_ids ?? postingIds;
      const nextIds = proposedIncluded
        ? Array.from(new Set([...base, accountId]))
        : base.filter((id) => id !== accountId);
      return api.put("/financial-reports/setup/BALANCE_SHEET", {
        selected_account_ids: nextIds,
        header_only: savedSetting?.header_only ?? false,
        current_year_earnings_account_id: setup.data.current_year_earnings_account_id,
      });
    },
    onSuccess: async () => {
      toast.success("COA mapping saved");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["financial-report-setup"] }),
        queryClient.invalidateQueries({ queryKey: ["financial-report-comparison"] }),
      ]);
      onSaved?.();
      onClose();
    },
    onError: (error: unknown) => toast.error(apiErrorMessage(error, "COA mapping could not be saved")),
  });

  // Posting-account mapping state
  const categoryOptions = useMemo(() => {
    const options: { key: string; label: string; rule: Rule }[] = [];
    for (const group of categories.data?.groups ?? []) {
      options.push({ key: `${group.code}:`, label: group.name, rule: group.rule });
      for (const subgroup of group.subgroups) options.push({ key: `${group.code}:${subgroup.code}`, label: `${group.name} / ${subgroup.name}`, rule: subgroup.rule });
    }
    return options;
  }, [categories.data]);
  const [categoryKey, setCategoryKey] = useState("");
  useEffect(() => {
    if (!open || activeMode !== "posting") return;
    if (categoryKey && categoryOptions.some((option) => option.key === categoryKey)) return;
    const matchingAccount = selectedAccountId
      ? categoryOptions.find((option) => option.rule.inventory_account?.id === selectedAccountId || option.rule.expense_account?.id === selectedAccountId || option.rule.asset_account?.id === selectedAccountId)
      : undefined;
    setCategoryKey(matchingAccount?.key ?? categoryOptions[0]?.key ?? "");
  }, [open, activeMode, categoryKey, categoryOptions, selectedAccountId]);
  const currentCategoryOption = categoryOptions.find((option) => option.key === categoryKey);
  const currentRule = currentCategoryOption?.rule;
  const [treatment, setTreatment] = useState<Treatment>("PER_RECEIPT");
  const [expenseId, setExpenseId] = useState<number | null>(null);
  const [inventoryId, setInventoryId] = useState<number | null>(null);
  const [assetId, setAssetId] = useState<number | null>(null);
  useEffect(() => {
    if (!currentRule) return;
    setTreatment(currentRule.inventory_treatment ?? "PER_RECEIPT");
    setExpenseId(currentRule.expense_account?.id ?? null);
    setInventoryId(currentRule.inventory_account?.id ?? null);
    setAssetId(currentRule.asset_account?.id ?? null);
  }, [currentRule?.id, categoryKey, currentRule]);
  const postingChanged = Boolean(currentRule) && (
    treatment !== (currentRule?.inventory_treatment ?? "PER_RECEIPT") ||
    expenseId !== (currentRule?.expense_account?.id ?? null) ||
    inventoryId !== (currentRule?.inventory_account?.id ?? null) ||
    assetId !== (currentRule?.asset_account?.id ?? null)
  );
  const postingAccounts = categories.data?.accounts ?? [];
  const expenseOptions = postingAccounts.filter((account) => (account.account_type === "EXPENSE" && account.normal_balance === "DEBIT") || (account.account_type === "ASSET" && account.normal_balance === "DEBIT" && account.account_code.startsWith("100-900-")));
  const inventoryOptions = postingAccounts.filter((account) => account.account_type === "ASSET" && account.normal_balance === "DEBIT" && account.account_code.startsWith("100-300-"));
  const assetOptions = postingAccounts.filter((account) => account.account_type === "ASSET" && account.normal_balance === "DEBIT" && account.account_code.startsWith("100-600-"));
  const accountLabel = (account: AccountLookup | null | undefined) => account ? `${account.account_code} — ${account.account_name}` : "Not set";

  const savePosting = useMutation({
    mutationFn: async () => {
      if (!currentCategoryOption || !currentRule) throw new Error("Select an item category first");
      const [groupCode, subgroupCode] = currentCategoryOption.key.split(":");
      return api.put("/accounting/category-accounts", {
        rules: [{
          group_code: groupCode,
          subgroup_code: subgroupCode ?? "",
          inventory_treatment: treatment,
          expense_account_id: expenseId,
          inventory_account_id: inventoryId,
          asset_account_id: assetId,
          is_active: currentRule.is_active,
          notes: currentRule.notes,
        }],
      });
    },
    onSuccess: async () => {
      toast.success("Posting-account mapping saved");
      await queryClient.invalidateQueries({ queryKey: ["item-category-accounts"] });
      onSaved?.();
      onClose();
    },
    onError: (error: unknown) => toast.error(apiErrorMessage(error, "Posting-account mapping could not be saved")),
  });

  if (!open) return null;

  const title = activeMode === "classification" ? "COA Mapping" : "Posting COA Mapping";
  const proposedLabel = kind === "PROFIT_LOSS"
    ? (proposedCategory ? categoryLabel(proposedCategory) : "Existing COA classification")
    : (proposedIncluded ? "Included in Balance Sheet" : "Excluded from Balance Sheet");
  const currentLabel = kind === "PROFIT_LOSS"
    ? (currentCategory ? categoryLabel(currentCategory) : "Existing COA classification")
    : (isSelectedForReport ? "Included in Balance Sheet" : "Excluded from Balance Sheet");

  return (
    <div className="coa-panel-backdrop print:hidden" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="coa-panel" role="dialog" aria-modal="true" aria-label="COA Mapping">
        <header className="coa-panel-header">
          <span className="coa-panel-icon"><ShieldCheck size={16} /></span>
          <div className="min-w-0 flex-1">
            <h2>{title}</h2>
            <p>Review the current mapping, choose the proposed mapping and apply it with an audit trail.</p>
          </div>
          <button type="button" className="workspace-tool" aria-label="Close COA Mapping" onClick={onClose}><X size={15} /></button>
        </header>

        <div className="coa-panel-tabs" role="tablist" aria-label="COA mapping type">
          <button type="button" role="tab" aria-selected={activeMode === "classification"} className={activeMode === "classification" ? "is-active" : ""} onClick={() => setActiveMode("classification")}>Report classification</button>
          <button type="button" role="tab" aria-selected={activeMode === "posting"} className={activeMode === "posting" ? "is-active" : ""} onClick={() => setActiveMode("posting")}>Posting accounts</button>
        </div>

        {!canManage && (
          <div className="coa-panel-body">
            <p className="coa-panel-note">Finance setup permission (finance.manage) is required to change COA mappings.</p>
          </div>
        )}

        {canManage && activeMode === "classification" && (
          <div className="coa-panel-body">
            {setup.isLoading ? <p className="coa-panel-note">Loading report setup…</p> : setup.isError ? (
              <p role="alert" className="coa-panel-note text-red-700">{apiErrorMessage(setup.error, "Report setup could not be loaded.")}</p>
            ) : (
              <>
                <label className="coa-field">Account
                  <select className={control} value={accountId ?? ""} onChange={(event) => setAccountId(Number(event.target.value) || null)}>
                    <option value="">Select account…</option>
                    {reportAccounts.map((account) => <option key={account.id} value={account.id}>{account.code} — {account.name}</option>)}
                  </select>
                </label>
                {selectedAccountLabel && selectedAccount && (
                  <p className="coa-panel-hint">Selected from report: {selectedAccountLabel}</p>
                )}
                <div className="coa-summary-card">
                  <div><small>Current mapping</small><strong>{accountId ? currentLabel : "Select an account"}</strong></div>
                  <div><small>Proposed mapping</small><strong>{accountId ? proposedLabel : "—"}</strong></div>
                </div>
                {kind === "PROFIT_LOSS" ? (
                  <label className="coa-field">New category
                    <select className={control} value={proposedCategory} disabled={!selectedAccount || selectedAccount.type !== "EXPENSE"} onChange={(event) => setProposedCategory(event.target.value)}>
                      <option value="">Existing COA classification</option>
                      {categoryChoices.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    {selectedAccount && selectedAccount.type !== "EXPENSE" && <span className="coa-panel-hint">Revenue is placed by the revenue section; classification applies to expense accounts only.</span>}
                  </label>
                ) : (
                  <label className="coa-check"><input type="checkbox" checked={proposedIncluded} disabled={!selectedAccount} onChange={(event) => setProposedIncluded(event.target.checked)} />Include this account in the Balance Sheet</label>
                )}
                <div className="coa-panel-block">
                  <h3>Scope</h3>
                  <p>Finance-wide report classification for every location, department and business unit. This changes report placement only — posting accounts and posted journals are not modified.</p>
                </div>
                <div className="coa-panel-block coa-impact">
                  <h3>Impact preview</h3>
                  <p>{accountId && selectedAccount
                    ? classificationChanged
                      ? kind === "PROFIT_LOSS"
                        ? `${selectedAccount.code} ${selectedAccount.name} will move from “${currentLabel}” to “${proposedLabel}” on the next Profit & Loss refresh. Historical reports reflect the new placement; journal entries stay unchanged.`
                        : `${selectedAccount.code} ${selectedAccount.name} will be ${proposedIncluded ? "included in" : "excluded from"} the Balance Sheet on the next refresh. Journal entries stay unchanged.`
                      : "No change yet. Choose a different category to preview the impact."
                    : "Select an account to preview the effect on report placement."}</p>
                </div>
                <footer className="coa-panel-footer">
                  <Button variant="outline" size="sm" type="button" onClick={onClose}>Cancel</Button>
                  <Button size="sm" type="button" disabled={!accountId || !classificationChanged || saveClassification.isPending} loading={saveClassification.isPending} onClick={() => saveClassification.mutate()}>Save mapping</Button>
                </footer>
              </>
            )}
          </div>
        )}

        {canManage && activeMode === "posting" && (
          <div className="coa-panel-body">
            {categories.isLoading ? <p className="coa-panel-note">Loading category accounts…</p> : categories.isError ? (
              <p role="alert" className="coa-panel-note text-red-700">{apiErrorMessage(categories.error, "Category accounting rules could not be loaded.")}</p>
            ) : (
              <>
                <label className="coa-field">Item category
                  <select className={control} value={categoryKey} onChange={(event) => setCategoryKey(event.target.value)}>
                    {categoryOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
                </label>
                <div className="coa-summary-card">
                  <div><small>Current treatment</small><strong>{currentRule?.inventory_treatment ?? "Choose per receipt"}</strong></div>
                  <div><small>Proposed treatment</small><strong>{treatment}</strong></div>
                  <div><small>Current expense</small><strong>{accountLabel(currentRule?.expense_account)}</strong></div>
                  <div><small>Current inventory</small><strong>{accountLabel(currentRule?.inventory_account)}</strong></div>
                </div>
                <div className="coa-grid-2">
                  <label className="coa-field">Inventory treatment
                    <select className={control} value={treatment} onChange={(event) => setTreatment(event.target.value as Treatment)}>{TREATMENTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                  </label>
                  <label className="coa-field">Proposed expense account
                    <select className={control} disabled={treatment === "FIXED_ASSET"} value={expenseId ?? ""} onChange={(event) => setExpenseId(Number(event.target.value) || null)}><option value="">Not set</option>{expenseOptions.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}</select>
                  </label>
                  <label className="coa-field">Proposed inventory account
                    <select className={control} disabled={!["STOCK", "PER_RECEIPT"].includes(treatment)} value={inventoryId ?? ""} onChange={(event) => setInventoryId(Number(event.target.value) || null)}><option value="">Not set</option>{inventoryOptions.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}</select>
                  </label>
                  <label className="coa-field">Proposed fixed-asset account
                    <select className={control} disabled={treatment !== "FIXED_ASSET"} value={assetId ?? ""} onChange={(event) => setAssetId(Number(event.target.value) || null)}><option value="">Not set</option>{assetOptions.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}</select>
                  </label>
                </div>
                <div className="coa-panel-block">
                  <h3>Scope</h3>
                  <p>Category default for all items without an explicit item-level override. Applies to future receiving and posting in every location and business unit. Existing posted journals are never reinterpreted.</p>
                </div>
                <div className="coa-panel-block coa-impact">
                  <h3>Impact preview</h3>
                  <p>{postingChanged
                    ? `Saving updates the default accounts for “${currentCategoryOption?.label}”. New postings use the proposed mapping; use the existing item-category backfill only if you explicitly want to copy defaults onto items.`
                    : `Items in “${currentCategoryOption?.label ?? "this category"}” currently default to expense ${accountLabel(currentRule?.expense_account)}, inventory ${accountLabel(currentRule?.inventory_account)} and fixed asset ${accountLabel(currentRule?.asset_account)}.`}</p>
                </div>
                <footer className="coa-panel-footer">
                  <Button variant="outline" size="sm" type="button" onClick={onClose}>Cancel</Button>
                  <Button size="sm" type="button" disabled={!currentRule || !postingChanged || savePosting.isPending} loading={savePosting.isPending} onClick={() => savePosting.mutate()}>Save mapping</Button>
                </footer>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
