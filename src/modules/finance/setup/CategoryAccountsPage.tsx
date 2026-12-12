import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/api/client";
import PageHeader from "@/components/common/PageHeader";
import ModuleSummary from "@/components/common/ModuleSummary";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import { FORM_UI } from "@/config/formUi";
import { apiErrorMessage } from "@/utils/apiError";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import type { AccountLookup } from "@/modules/master/chart-of-accounts/types";

type Treatment =
  | "STOCK"
  | "DIRECT_USE"
  | "FIXED_ASSET"
  | "NON_STOCK"
  | "PER_RECEIPT"
  | "REVIEW_REQUIRED";

type Rule = {
  id: number | null;
  inventory_treatment: Treatment | null;
  expense_account: AccountLookup | null;
  inventory_account: AccountLookup | null;
  asset_account: AccountLookup | null;
  is_active: boolean;
  notes: string | null;
};

type Subgroup = { id: number; code: string; name: string; usage_count: number; rule: Rule };
type Group = { id: number; code: string; name: string; usage_count: number; rule: Rule; subgroups: Subgroup[] };

type Health = {
  is_healthy: boolean;
  categories_total: number;
  categories_configured: number;
  checks: {
    categories_missing_expense: number;
    categories_missing_inventory: number;
    categories_missing_fixed_asset: number;
    items_missing_expense: number;
    items_missing_inventory: number;
    items_review_required: number;
    locations_missing_inventory: number;
  };
  categories_missing_expense: string[];
  categories_missing_inventory: string[];
  categories_missing_fixed_asset: string[];
  items_total: number;
  locations_without_inventory: { id: number; name: string }[];
};

type Response = { groups: Group[]; health: Health };

type Draft = {
  inventory_treatment: Treatment;
  expense_account_id: number | null;
  inventory_account_id: number | null;
  asset_account_id: number | null;
  is_active: boolean;
};

const TREATMENTS: { value: Treatment; label: string }[] = [
  { value: "PER_RECEIPT", label: "Choose per receipt" },
  { value: "DIRECT_USE", label: "Direct use" },
  { value: "STOCK", label: "Warehouse stock" },
  { value: "FIXED_ASSET", label: "Fixed asset" },
  { value: "NON_STOCK", label: "Non-stock" },
  { value: "REVIEW_REQUIRED", label: "Review required" },
];

const controlClass = `${FORM_UI.controlBase} ${FORM_UI.density[FORM_UI.defaultDensity].control}`;

const emptyDraft = (rule?: Rule | null): Draft => ({
  inventory_treatment: rule?.inventory_treatment ?? "PER_RECEIPT",
  expense_account_id: rule?.expense_account?.id ?? null,
  inventory_account_id: rule?.inventory_account?.id ?? null,
  asset_account_id: rule?.asset_account?.id ?? null,
  is_active: rule?.is_active ?? true,
});

function accountLabel(account: AccountLookup | null | undefined) {
  if (!account) return "Not set";
  return `${account.account_code} — ${account.account_name}`;
}

export default function CategoryAccountsPage() {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  const config = useQuery({
    queryKey: ["item-category-accounts"],
    queryFn: async () => {
      const [payload, accounts] = await Promise.all([
        api.get<Response>("/accounting/category-accounts").then((response) => response.data),
        getAllAccountLookup({ is_active: true, is_posting: true }),
      ]);
      return { ...payload, accounts };
    },
  });

  useEffect(() => {
    if (!config.data) return;
    const next: Record<string, Draft> = {};
    for (const group of config.data.groups) {
      next[`${group.code}:`] = emptyDraft(group.rule);
      for (const subgroup of group.subgroups) {
        next[`${group.code}:${subgroup.code}`] = emptyDraft(subgroup.rule);
      }
    }
    setDrafts(next);
  }, [config.data]);

  const accounts = useMemo(() => config.data?.accounts ?? [], [config.data]);
  const health = config.data?.health;

  const expenseOptions = useMemo(
    () =>
      accounts.filter(
        (account) =>
          (account.account_type === "EXPENSE" && account.normal_balance === "DEBIT") ||
          (account.account_type === "ASSET" &&
            account.normal_balance === "DEBIT" &&
            account.account_code.startsWith("100-900-")),
      ),
    [accounts],
  );
  const inventoryOptions = useMemo(
    () =>
      accounts.filter(
        (account) =>
          account.account_type === "ASSET" &&
          account.normal_balance === "DEBIT" &&
          account.account_code.startsWith("100-300-"),
      ),
    [accounts],
  );
  const assetOptions = useMemo(
    () =>
      accounts.filter(
        (account) =>
          account.account_type === "ASSET" &&
          account.normal_balance === "DEBIT" &&
          account.account_code.startsWith("100-600-"),
      ),
    [accounts],
  );

  const update = (key: string, value: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [key]: { ...(current[key] ?? emptyDraft()), ...value } }));

  const save = useMutation({
    mutationFn: async () => {
      if (!config.data) throw new Error("Category rules are not loaded");
      const worthSaving = (draft: Draft, rule: Rule) =>
        Boolean(rule.id) ||
        draft.inventory_treatment !== "PER_RECEIPT" ||
        draft.expense_account_id != null ||
        draft.inventory_account_id != null ||
        draft.asset_account_id != null ||
        !draft.is_active;
      const rules: Record<string, unknown>[] = [];
      for (const group of config.data.groups) {
        const groupDraft = drafts[`${group.code}:`] ?? emptyDraft(group.rule);
        if (worthSaving(groupDraft, group.rule)) {
          rules.push({
            group_code: group.code,
            subgroup_code: "",
            inventory_treatment: groupDraft.inventory_treatment,
            expense_account_id: groupDraft.expense_account_id,
            inventory_account_id: groupDraft.inventory_account_id,
            asset_account_id: groupDraft.asset_account_id,
            is_active: groupDraft.is_active,
          });
        }
        for (const subgroup of group.subgroups) {
          const draft = drafts[`${group.code}:${subgroup.code}`] ?? emptyDraft(subgroup.rule);
          if (!worthSaving(draft, subgroup.rule)) continue;
          rules.push({
            group_code: group.code,
            subgroup_code: subgroup.code,
            inventory_treatment: draft.inventory_treatment,
            expense_account_id: draft.expense_account_id,
            inventory_account_id: draft.inventory_account_id,
            asset_account_id: draft.asset_account_id,
            is_active: draft.is_active,
          });
        }
      }
      return (await api.put<Response>("/accounting/category-accounts", { rules })).data;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["item-category-accounts"] });
      toast.success("Category accounting rules saved");
    },
    onError: (error) =>
      toast.error(apiErrorMessage(error, "Category accounting rules could not be saved")),
  });

  const renderRow = (
    key: string,
    code: string,
    name: string,
    usage: number,
    rule: Rule,
    indent = false,
  ) => {
    const draft = drafts[key] ?? emptyDraft(rule);
    const configured = Boolean(draft.expense_account_id || draft.inventory_account_id || draft.asset_account_id);
    return (
      <tr key={key} className="border-t align-top">
        <td className={`p-2 ${indent ? "pl-6" : ""}`}>
          <div className="font-medium text-slate-800">{name}</div>
          <div className="text-xs text-slate-500">
            {code} · {usage.toLocaleString("en-US")} items
          </div>
        </td>
        <td className="p-2">
          <select
            aria-label={`Treatment for ${name}`}
            className={controlClass}
            value={draft.inventory_treatment}
            onChange={(event) =>
              update(key, { inventory_treatment: event.target.value as Treatment })
            }
          >
            {TREATMENTS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </td>
        <td className="p-2">
          <select
            aria-label={`Expense account for ${name}`}
            className={controlClass}
            value={draft.expense_account_id ?? ""}
            disabled={draft.inventory_treatment === "FIXED_ASSET"}
            onChange={(event) =>
              update(key, {
                expense_account_id: event.target.value ? Number(event.target.value) : null,
              })
            }
          >
            <option value="">Not set</option>
            {expenseOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account)}
              </option>
            ))}
          </select>
        </td>
        <td className="p-2">
          <select
            aria-label={`Inventory account for ${name}`}
            className={controlClass}
            value={draft.inventory_account_id ?? ""}
            disabled={!["STOCK", "PER_RECEIPT"].includes(draft.inventory_treatment)}
            onChange={(event) =>
              update(key, {
                inventory_account_id: event.target.value ? Number(event.target.value) : null,
              })
            }
          >
            <option value="">Not set</option>
            {inventoryOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account)}
              </option>
            ))}
          </select>
        </td>
        <td className="p-2">
          <select
            aria-label={`Fixed asset account for ${name}`}
            className={controlClass}
            value={draft.asset_account_id ?? ""}
            disabled={draft.inventory_treatment !== "FIXED_ASSET"}
            onChange={(event) =>
              update(key, {
                asset_account_id: event.target.value ? Number(event.target.value) : null,
              })
            }
          >
            <option value="">Not set</option>
            {assetOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account)}
              </option>
            ))}
          </select>
        </td>
        <td className="p-2 text-center">
          <input
            aria-label={`Active for ${name}`}
            type="checkbox"
            className="h-4 w-4 accent-emerald-600"
            checked={draft.is_active}
            onChange={(event) => update(key, { is_active: event.target.checked })}
          />
        </td>
        <td className="p-2">
          <Badge variant={configured ? "success" : "warning"}>
            {configured ? "Mapped" : "Needs mapping"}
          </Badge>
        </td>
      </tr>
    );
  };

  return (
    <DataWorkspace area="Finance">
      <div className="space-y-6">
        <PageHeader
          title="Item Categories"
          description="Category defaults for inventory treatment, expense, inventory asset and fixed asset. Explicit Item Master choices always win."
        />

        {config.isLoading ? (
          <Loading message="Loading category accounting rules…" />
        ) : config.isError ? (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <p className="font-medium">Category accounting rules could not be loaded.</p>
            <p>{apiErrorMessage(config.error, "Please retry.")}</p>
          </div>
        ) : !config.data?.groups.length ? (
          <Empty
            title="No BUY item categories"
            description="Create item groups and subgroups in Item Master first."
          />
        ) : (
          <>
            <ModuleSummary
              metrics={[
                { label: "Categories configured", value: `${health?.categories_configured ?? 0} of ${health?.categories_total ?? 0}` },
                { label: "Items needing expense", value: String(health?.checks.items_missing_expense ?? 0) },
                { label: "Items needing inventory", value: String(health?.checks.items_missing_inventory ?? 0) },
                { label: "Status", value: health?.is_healthy ? "Healthy" : "Needs attention" },
              ]}
            />

            {health && !health.is_healthy ? (
              <Card className="border-amber-200 bg-amber-50/60">
                <h2 className="font-semibold text-amber-950">Setup health</h2>
                <ul className="mt-2 space-y-1 text-sm text-amber-900">
                  {health.categories_missing_expense.length > 0 && (
                    <li>
                      Categories without an expense account: {health.categories_missing_expense.join(", ")}
                    </li>
                  )}
                  {health.categories_missing_inventory.length > 0 && (
                    <li>
                      Stock categories without an inventory account: {health.categories_missing_inventory.join(", ")}
                    </li>
                  )}
                  {health.categories_missing_fixed_asset.length > 0 && (
                    <li>
                      Asset categories without a fixed asset account: {health.categories_missing_fixed_asset.join(", ")}
                    </li>
                  )}
                  {health.checks.items_missing_expense > 0 && (
                    <li>{health.checks.items_missing_expense.toLocaleString("en-US")} items have no expense account.</li>
                  )}
                  {health.checks.items_missing_inventory > 0 && (
                    <li>{health.checks.items_missing_inventory.toLocaleString("en-US")} stock items have no inventory account.</li>
                  )}
                  {health.checks.items_review_required > 0 && (
                    <li>{health.checks.items_review_required.toLocaleString("en-US")} items are still marked Review Required.</li>
                  )}
                  {health.locations_without_inventory.length > 0 && (
                    <li>
                      Locations without an inventory mapping: {health.locations_without_inventory.map((row) => row.name).join(", ")}
                    </li>
                  )}
                </ul>
              </Card>
            ) : null}

            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1080px] text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="p-2">Category</th>
                      <th className="p-2">Treatment default</th>
                      <th className="p-2">Expense / consumption</th>
                      <th className="p-2">Inventory asset</th>
                      <th className="p-2">Fixed asset</th>
                      <th className="p-2 text-center">Active</th>
                      <th className="p-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {config.data.groups.map((group) => (
                      <Fragment key={group.code}>
                        {renderRow(`${group.code}:`, group.code, group.name, group.usage_count, group.rule)}
                        {group.subgroups.map((subgroup) =>
                          renderRow(
                            `${group.code}:${subgroup.code}`,
                            subgroup.code,
                            subgroup.name,
                            subgroup.usage_count,
                            subgroup.rule,
                            true,
                          ),
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-500">
                Group rows are the fallback for every subgroup. Subgroup rows override them. Accounts are
                resolved in this order: explicit item, category, location, global default.
              </p>
              <Button loading={save.isPending} onClick={() => save.mutate()}>
                Save category rules
              </Button>
            </div>
          </>
        )}
      </div>
    </DataWorkspace>
  );
}
