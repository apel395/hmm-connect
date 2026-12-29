import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Download, Plus, Search } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import Dialog, { DialogContent } from "@/components/ui/Dialog";
import { getCashAccounts, getCashActivity } from "./api";
import { todayLocal } from "@/utils/dateConstraints";

type CashAccountSummary = {
  account_id: number;
  account_code: string;
  account_name: string;
  account_subtype: string;
  opening_balance: string | number;
  total_inflow: string | number;
  total_outflow: string | number;
  closing_balance: string | number;
  last_transaction_date?: string | null;
};

type CashActivityRow = {
  journal_line_id: number;
  date: string;
  journal_id: number;
  journal_number: string;
  transaction_type?: string | null;
  reference_type?: string | null;
  reference_number?: string | null;
  description?: string | null;
  counterparty?: string | null;
  cash_inflow: string | number;
  cash_outflow: string | number;
  running_balance: string | number;
  direction?: string | null;
  cash_flow_category?: string | null;
  source_route?: string | null;
  status?: string | null;
  bank_clearance?: string | null;
};

type CashActivityResponse = {
  account: { id: number; account_code: string; account_name: string; account_subtype: string };
  opening_balance: string | number;
  items: CashActivityRow[];
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
  has_next: boolean;
  has_previous: boolean;
};

type DayRow = {
  date: string;
  opening: number;
  inflow: number;
  outflow: number;
  net: number;
  closing: number;
  items: CashActivityRow[];
};

const money = (value: unknown) =>
  Number(value || 0).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const monthStart = () => `${todayLocal().slice(0, 7)}-01`;

const formatDate = (value: string) => {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

const formatShortDate = (value: string) => {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
};

const rangeLabel = (from: string, to: string) => {
  if (!from || !to) return "All dates";
  const fromDate = new Date(`${from}T00:00:00`);
  const toDate = new Date(`${to}T00:00:00`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return `${from} – ${to}`;
  const sameMonth = fromDate.getFullYear() === toDate.getFullYear() && fromDate.getMonth() === toDate.getMonth();
  if (sameMonth) return `${formatShortDate(from)}–${formatShortDate(to)} ${toDate.getFullYear()}`;
  return `${formatShortDate(from)} ${fromDate.getFullYear()} – ${formatShortDate(to)} ${toDate.getFullYear()}`;
};

const enumerateDates = (from: string, to: string) => {
  if (!from || !to || from > to) return [];
  const dates: string[] = [];
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return dates;
  for (let cursor = new Date(start); cursor <= end && dates.length < 366; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    dates.push(cursor.toISOString().slice(0, 10));
  }
  return dates;
};

const groupLabel = (subtype: string) => {
  if (subtype === "PETTY_CASH") return "Petty Cash";
  if (subtype === "BANK") return "Bank Accounts";
  return "Other Cash Accounts";
};

const sourceCode = (referenceType?: string | null) => {
  const value = String(referenceType || "").toUpperCase();
  if (!value) return "JE";
  if (value.includes("SUPPLIER") || value === "AP") return "AP";
  if (value.includes("CUSTOMER") || value.includes("RECEIPT") || value.includes("AR_")) return "AR";
  if (value === "GENERAL_CASHIER") return "PC";
  if (value === "BANK_TRANSFER") return "BT";
  if (value.includes("FRONT") || value === "FO") return "FO";
  if (value.includes("INVOICE")) return "AP";
  return "JE";
};

const clearanceLabel = (row: CashActivityRow) =>
  row.bank_clearance || (row as CashActivityRow & { reconciliation_status?: string | null }).reconciliation_status || "—";

const fetchAllActivity = async (accountId: number, dateFrom: string, dateTo: string) => {
  const first = (await getCashActivity(accountId, {
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
    page: 1,
    page_size: 100,
  })) as CashActivityResponse;
  const items = [...(first.items ?? [])];
  let current = first;
  let page = first.page || 1;
  while (current.has_next && page < 50) {
    page += 1;
    current = (await getCashActivity(accountId, {
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      page,
      page_size: 100,
    })) as CashActivityResponse;
    items.push(...(current.items ?? []));
  }
  return { ...first, items };
};

export default function CashBankPage() {
  const nav = useNavigate();
  const today = todayLocal();
  const [dateFrom, setDateFrom] = useState(monthStart);
  const [dateTo, setDateTo] = useState(today);
  const [search, setSearch] = useState("");
  const [selectedAccountId, setSelectedAccountId] = useState<number | undefined>();
  const [expandedDay, setExpandedDay] = useState<string | null>(null);

  const invalidPeriod = Boolean(dateFrom && dateTo && dateFrom > dateTo);
  const accounts = useQuery({
    queryKey: ["cash-bank-accounts", dateFrom, dateTo],
    enabled: !invalidPeriod,
    queryFn: () => getCashAccounts({ date_from: dateFrom || undefined, date_to: dateTo || undefined }) as Promise<CashAccountSummary[]>,
  });
  const accountList = useMemo(() => accounts.data ?? [], [accounts.data]);

  useEffect(() => {
    if (!accountList.length) return;
    if (!selectedAccountId || !accountList.some((account) => account.account_id === selectedAccountId)) {
      setSelectedAccountId(accountList[0].account_id);
    }
  }, [accountList, selectedAccountId]);

  const selectedAccount = accountList.find((account) => account.account_id === selectedAccountId) ?? null;
  const activity = useQuery({
    queryKey: ["cash-bank-activity", selectedAccountId, dateFrom, dateTo],
    enabled: Boolean(selectedAccountId) && !invalidPeriod,
    queryFn: () => fetchAllActivity(selectedAccountId as number, dateFrom, dateTo),
  });

  const filteredAccounts = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return accountList;
    return accountList.filter((account) =>
      `${account.account_code} ${account.account_name} ${account.account_subtype}`.toLowerCase().includes(query),
    );
  }, [accountList, search]);

  const groupedAccounts = useMemo(() => {
    const order = ["PETTY_CASH", "BANK", "CASH"];
    return order
      .map((subtype) => ({ subtype, label: groupLabel(subtype), accounts: filteredAccounts.filter((account) => account.account_subtype === subtype) }))
      .filter((group) => group.accounts.length > 0);
  }, [filteredAccounts]);

  const dayRows = useMemo<DayRow[]>(() => {
    if (!selectedAccount) return [];
    const dates = enumerateDates(dateFrom, dateTo);
    const byDate = new Map<string, CashActivityRow[]>();
    for (const item of activity.data?.items ?? []) {
      if (!byDate.has(item.date)) byDate.set(item.date, []);
      byDate.get(item.date)!.push(item);
    }
    let running = Number(selectedAccount.opening_balance || activity.data?.opening_balance || 0);
    return dates.map((date) => {
      const items = byDate.get(date) ?? [];
      const inflow = items.reduce((sum, item) => sum + Number(item.cash_inflow || 0), 0);
      const outflow = items.reduce((sum, item) => sum + Number(item.cash_outflow || 0), 0);
      const opening = running;
      const net = inflow - outflow;
      if (items.length) {
        const last = [...items].reverse().find((item) => item.running_balance !== undefined && item.running_balance !== null);
        running = last ? Number(last.running_balance) : opening + net;
      } else {
        running = opening + net;
      }
      return { date, opening, inflow, outflow, net, closing: running, items };
    });
  }, [activity.data, dateFrom, dateTo, selectedAccount]);

  const selectedDay = dayRows.find((row) => row.date === expandedDay) ?? null;
  const transactionDays = dayRows.filter((row) => row.items.length > 0).length;
  const newTransactionPath = selectedAccount?.account_subtype === "PETTY_CASH" ? "/cash-bank/petty-cash" : "/cash-bank/transfers";

  const exportCsv = () => {
    if (!selectedAccount) return;
    const lines = [
      ["Date", "Transactions", "Money In", "Money Out", "Net Movement", "Closing Balance"],
      ...dayRows.map((row) => [
        row.date,
        String(row.items.length),
        String(row.inflow),
        String(row.outflow),
        String(row.net),
        String(row.closing),
      ]),
    ];
    const csv = lines.map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `cash-bank-${selectedAccount.account_code}-${dateFrom}-${dateTo}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const openDay = (row: DayRow) => {
    if (row.items.length) setExpandedDay(row.date);
  };

  return (
    <>
      <div className="cash-bank-workspace flex min-w-0 flex-col gap-2 lg:h-full lg:min-h-0">
        <PageHeader
          title="Cash & Bank"
          description="Review daily cash and bank account movements, balances, and source journals."
          actions={
            <>
              <span className="inline-flex h-7 items-center rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-600">
                Consolidated
              </span>
              <span className="hidden text-xs text-slate-500 sm:inline">{rangeLabel(dateFrom, dateTo)}</span>
              <Button variant="outline" size="sm" disabled={!selectedAccount || !dayRows.length} onClick={exportCsv}>
                <Download size={14} /> Export
              </Button>
              <Button size="sm" disabled={!selectedAccount} onClick={() => nav(newTransactionPath)}>
                <Plus size={14} /> New Transaction
              </Button>
            </>
          }
        />

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
            From
            <input aria-label="From date" type="date" className="h-7 rounded border border-slate-300 bg-white px-2 text-xs text-slate-700" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setExpandedDay(null); }} />
          </label>
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
            To
            <input aria-label="To date" type="date" className="h-7 rounded border border-slate-300 bg-white px-2 text-xs text-slate-700" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setExpandedDay(null); }} />
          </label>
          <span className="text-xs text-slate-500">{rangeLabel(dateFrom, dateTo)}</span>
        </div>

        {invalidPeriod && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            From date must be on or before To date.
          </div>
        )}
        {accounts.isError && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            Cash and bank accounts could not be loaded.{" "}
            <button type="button" className="font-semibold underline" onClick={() => accounts.refetch()}>Try again</button>
          </div>
        )}

        <div className="grid gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[245px_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
              <span className="text-sm font-semibold text-slate-900">Accounts</span>
              <span className="text-xs text-slate-500">{filteredAccounts.length}</span>
            </div>
            <div className="border-b border-slate-200 p-2">
              <div className="flex h-8 items-center gap-2 rounded-md border border-slate-300 bg-white px-2">
                <Search size={14} className="text-slate-400" />
                <input
                  aria-label="Find account or COA code"
                  placeholder="Find account or COA code"
                  className="min-w-0 flex-1 border-0 bg-transparent text-xs outline-none"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {accounts.isLoading && <div className="px-2 py-3 text-xs text-slate-500">Loading accounts…</div>}
              {!accounts.isLoading && !filteredAccounts.length && <div className="px-2 py-3 text-xs text-slate-500">No cash or bank account found.</div>}
              {groupedAccounts.map((group) => (
                <div key={group.subtype} className="mb-2 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{group.label}</div>
                  {group.accounts.map((account) => {
                    const active = account.account_id === selectedAccountId;
                    return (
                      <button
                        key={account.account_id}
                        type="button"
                        onClick={() => { setSelectedAccountId(account.account_id); setExpandedDay(null); }}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${active ? "bg-emerald-50 font-semibold text-emerald-800" : "text-slate-600 hover:bg-slate-50"}`}
                      >
                        <span className="w-[74px] shrink-0 font-mono text-[11px]">{account.account_code}</span>
                        <span className="min-w-0 flex-1 truncate" title={account.account_name}>{account.account_name}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </aside>

          <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-[11px] text-slate-500">{selectedAccount?.account_code ?? "—"}</span>
                  <h2 className="truncate text-sm font-semibold text-slate-900">{selectedAccount?.account_name ?? "Select an account"}</h2>
                </div>
              </div>
              <span className="text-[11px] font-medium text-slate-500">IDR</span>
            </div>

            <div className="grid grid-cols-2 border-b border-slate-200 md:grid-cols-4">
              {[
                ["Period opening", selectedAccount?.opening_balance],
                ["Money in", selectedAccount?.total_inflow],
                ["Money out", selectedAccount?.total_outflow],
                ["Period closing", selectedAccount?.closing_balance],
              ].map(([label, value]) => (
                <div key={String(label)} className="border-b border-slate-100 px-3 py-2 md:border-b-0 md:border-r md:last:border-r-0">
                  <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">{money(value)}</div>
                </div>
              ))}
            </div>

            {activity.isError ? (
              <div role="alert" className="m-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                Account movements could not be loaded.{" "}
                <button type="button" className="font-semibold underline" onClick={() => activity.refetch()}>Try again</button>
              </div>
            ) : (
              <div className="min-h-0 overflow-auto">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-[150px] px-3 py-2 font-semibold">Date</th>
                      <th className="w-[100px] px-3 py-2 text-right font-semibold">Transactions</th>
                      <th className="px-3 py-2 text-right font-semibold">Money in</th>
                      <th className="px-3 py-2 text-right font-semibold">Money out</th>
                      <th className="px-3 py-2 text-right font-semibold">Net movement</th>
                      <th className="px-3 py-2 text-right font-semibold">Closing balance</th>
                      <th className="w-[34px] px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {activity.isLoading && (
                      <tr><td colSpan={7} className="px-3 py-8 text-center text-xs text-slate-500">Loading daily transactions…</td></tr>
                    )}
                    {!activity.isLoading && !dayRows.length && (
                      <tr><td colSpan={7} className="px-3 py-8 text-center text-xs text-slate-500">No calendar days in the selected period.</td></tr>
                    )}
                    {dayRows.map((row) => {
                      const hasItems = row.items.length > 0;
                      const active = expandedDay === row.date;
                      return (
                        <tr
                          key={row.date}
                          tabIndex={hasItems ? 0 : -1}
                          aria-label={hasItems ? `Open ${formatDate(row.date)} transactions` : undefined}
                          onClick={() => openDay(row)}
                          onKeyDown={(event) => { if (hasItems && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); openDay(row); } }}
                          className={`border-b border-slate-100 text-xs ${hasItems ? "cursor-pointer hover:bg-emerald-50/40" : "text-slate-400"} ${active ? "bg-emerald-50" : ""}`}
                        >
                          <td className={`px-3 py-2 font-medium ${hasItems ? "text-slate-800" : "text-slate-400"}`}>{formatDate(row.date)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-600">{hasItems ? row.items.length : "–"}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">{hasItems ? money(row.inflow) : "–"}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">{hasItems ? money(row.outflow) : "–"}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">{hasItems ? money(row.net) : "–"}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{money(row.closing)}</td>
                          <td className="px-2 py-2 text-right text-slate-400">{hasItems ? <ChevronRight size={14} /> : null}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-1.5 text-[11px] text-slate-500">
              <span>{dayRows.length} calendar days · {transactionDays} days with transactions</span>
              <span>{activity.data?.items.length ?? 0} posted transactions in period</span>
            </div>
          </section>
        </div>
      </div>

      <Dialog open={Boolean(selectedDay)} onOpenChange={(open) => { if (!open) setExpandedDay(null); }}>
        <DialogContent className="max-w-5xl">
          {selectedDay && selectedAccount && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 pr-10">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Transactions · {formatDate(selectedDay.date)}</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {selectedAccount.account_code} · {selectedAccount.account_name} · IDR
                  </p>
                </div>
                <Button size="sm" onClick={() => nav(newTransactionPath)}>
                  <Plus size={14} /> New Transaction
                </Button>
              </div>
              <div className="grid grid-cols-2 border-b border-slate-200 md:grid-cols-4">
                {[
                  ["Day opening", selectedDay.opening],
                  ["Money in", selectedDay.inflow],
                  ["Money out", selectedDay.outflow],
                  ["Day closing", selectedDay.closing],
                ].map(([label, value]) => (
                  <div key={String(label)} className="border-b border-slate-100 px-4 py-2 md:border-b-0 md:border-r md:last:border-r-0">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
                    <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">{money(value)}</div>
                  </div>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full min-w-[900px] border-collapse text-left">
                  <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Time</th>
                      <th className="px-3 py-2 font-semibold">Journal</th>
                      <th className="px-3 py-2 font-semibold">Description</th>
                      <th className="px-3 py-2 font-semibold">Source</th>
                      <th className="px-3 py-2 text-right font-semibold">Money in</th>
                      <th className="px-3 py-2 text-right font-semibold">Money out</th>
                      <th className="px-3 py-2 font-semibold">GL status</th>
                      <th className="px-3 py-2 font-semibold">Bank clearance</th>
                      <th className="px-3 py-2 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDay.items.map((row) => (
                      <tr key={row.journal_line_id} className="border-b border-slate-100 text-xs">
                        <td className="px-3 py-2 tabular-nums text-slate-600">—</td>
                        <td className="px-3 py-2">
                          <Link className="font-semibold text-emerald-700 hover:underline" to={`/journal-entries/${row.journal_id}`}>
                            {row.journal_number}
                          </Link>
                        </td>
                        <td className="max-w-[260px] px-3 py-2">
                          <div className="truncate text-slate-800" title={row.description || undefined}>{row.description || "—"}</div>
                          {(row.counterparty || row.reference_number) && (
                            <div className="truncate text-[10px] text-slate-500">{[row.counterparty, row.reference_number].filter(Boolean).join(" · ")}</div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">{sourceCode(row.reference_type)}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-800">
                          {Number(row.cash_inflow || 0) ? money(row.cash_inflow) : <span className="text-slate-400">–</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-800">
                          {Number(row.cash_outflow || 0) ? money(row.cash_outflow) : <span className="text-slate-400">–</span>}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={row.status && row.status !== "POSTED" ? "warning" : "success"}>{row.status ? row.status.charAt(0) + row.status.slice(1).toLowerCase() : "Posted"}</Badge>
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={clearanceLabel(row) === "—" ? "outline" : "secondary"}>{clearanceLabel(row)}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Link className="font-medium text-emerald-700 hover:underline" to={row.source_route || `/journal-entries/${row.journal_id}`}>
                            View
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 text-xs font-semibold text-slate-900">
                      <td className="px-3 py-2" colSpan={4}>Daily totals</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(selectedDay.inflow)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(selectedDay.outflow)}</td>
                      <td className="px-3 py-2" colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-2 text-xs text-slate-500">
                <span>{selectedDay.items.length} transaction{selectedDay.items.length === 1 ? "" : "s"}</span>
                <Button size="sm" variant="outline" onClick={() => setExpandedDay(null)}>Close</Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
