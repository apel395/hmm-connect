import type { UseQueryResult } from "@tanstack/react-query";
import type { inventoryApi } from "../api";

export default function InventoryAccountFilter({
  accounts,
  value,
  onChange,
  inputClassName,
  inline = false,
}: {
  accounts: UseQueryResult<Awaited<ReturnType<typeof inventoryApi.accounts>>>;
  value: string;
  onChange: (value: string) => void;
  inputClassName: string;
  inline?: boolean;
}) {
  return (
    <div className="min-w-0 max-w-full">
      <label className={inline ? "inline-flex items-center gap-1 text-[11px] text-slate-600" : "flex flex-col gap-1 text-xs"}>
        Inventory account (COA)
        <select aria-label="Inventory account (COA)" className={inputClassName} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">All inventory accounts</option>
          {accounts.data?.map((account) => (
            <option key={account.id} value={account.id}>{account.account_number} · {account.account_name}</option>
          ))}
        </select>
      </label>
      {accounts.isError && (
        <button type="button" className="text-left text-xs text-red-700 underline" onClick={() => void accounts.refetch()}>
          Retry loading accounts
        </button>
      )}
    </div>
  );
}
