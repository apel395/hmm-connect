import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import SearchableSelect from "@/components/form/SearchableSelect";
import type { AccountLookup, AccountType } from "@/modules/master/chart-of-accounts/types";

const accountGroups: { type: AccountType; label: string }[] = [
  { type: "ASSET", label: "Assets" },
  { type: "LIABILITY", label: "Liabilities" },
  { type: "EQUITY", label: "Equity" },
  { type: "REVENUE", label: "Revenue" },
  { type: "EXPENSE", label: "Expenses" },
];

export default function LedgerAccountPicker({ accounts, activeId, loading, onSelect }: {
  accounts?: AccountLookup[];
  activeId: string;
  loading: boolean;
  onSelect: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const grouped = useMemo(() => {
    const term = search.trim().toLowerCase();
    const visible = (accounts ?? []).filter(account => account.is_posting && account.account_type !== "STATISTIC" &&
      `${account.account_code} ${account.account_name}`.toLowerCase().includes(term));
    return accountGroups.map(group => ({
      ...group,
      accounts: visible.filter(account => account.account_type === group.type),
    })).filter(group => group.accounts.length > 0);
  }, [accounts, search]);
  const mobileOptions = useMemo(() =>
    (accounts ?? []).filter(account => account.is_posting && account.account_type !== "STATISTIC").map(account => ({
      id: account.id,
      label: `${account.account_code} — ${account.account_name}${account.is_active ? "" : " (Inactive)"}`,
    })), [accounts]);

  return <>
    <aside className="gl-accounts print:hidden" aria-label="Ledger accounts">
      <div className="gl-accounts-heading">
        <h2>Accounts</h2>
        <label className="gl-search">
          <Search size={14} aria-hidden="true" />
          <input data-form-control aria-label="Find account" placeholder="Find code or account" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
      </div>
      <div className="gl-accounts-list">
        <button type="button" aria-pressed={!activeId} className="gl-account-option" onClick={() => onSelect("")}>All accounts</button>
        {grouped.map(group => <section key={group.type}>
          <h3>{group.label}</h3>
          {group.accounts.map(account => <button type="button" key={account.id}
            aria-pressed={String(account.id) === activeId} className="gl-account-option"
            title={`${account.account_code} — ${account.account_name}${account.is_active ? "" : " (Inactive)"}`}
            onClick={() => onSelect(String(account.id))}>
            <span className="font-mono text-[11px] text-neutral-600">{account.account_code}</span>
            <span className="min-w-0 truncate">{account.account_name}</span>
          </button>)}
        </section>)}
        {!grouped.length && <p className="px-3 py-2 text-xs text-neutral-600">{loading ? "Loading accounts…" : "No matching accounts"}</p>}
      </div>
    </aside>
    <div className="gl-accounts-mobile print:hidden">
      <SearchableSelect label="Account" placeholder="All accounts" value={activeId ? Number(activeId) : undefined} options={mobileOptions}
        disabled={loading} onChange={id => onSelect(id ? String(id) : "")} />
    </div>
  </>;
}
