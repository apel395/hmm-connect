import { useState } from "react";
import { Link } from "react-router-dom";
import Dialog, { DialogContent, DialogTitle, DialogDescription } from "@/components/ui/Dialog";
import { selectRelatedAccounts, contribution } from "./reportAttribution";
import { profitLossComparisons, profitLossLabel, profitLossMetricNames, worksheetAmount, worksheetMoney, type ProfitLossMetric } from "./profitLossWorksheet";
import type { Amounts, Period, Report } from "./FinancialReportPage";
import "./profitLossWorksheet.css";

export type PresentationRow = { key: string; label: string; kind: "category" | "detail" | "subtotal"; account_ids: number[]; member_keys?: string[]; periods: Record<Period, Amounts> };
export type RelatedAccount = { source_departments?: { id: number; name: string }[]; presentation_key?: string; coa_account_name?: string; legacy_codes?: string[]; source_slice?: boolean; account_id: number; account_code: string; account_name: string; category: string; periods: Record<Period, Amounts> };

function amountClass(value: string | number | null | undefined, metric: ProfitLossMetric) {
  if (value == null || Number(value) === 0) return "text-slate-500";
  if (Number(value) < 0) return "text-[color:#875651]";
  return metric === "variance" || metric.endsWith("_change") ? "text-emerald-800" : "text-slate-900";
}

export default function ProfitLossTable({
  data, periods, asOf, printable = false, onMapAccount, metrics = profitLossComparisons.all,
}: {
  data: Report;
  periods: Period[];
  asOf: string;
  printable?: boolean;
  onMapAccount?: (account: RelatedAccount) => void;
  metrics?: readonly ProfitLossMetric[];
}) {
  const [selected, setSelected] = useState<PresentationRow | null>(null);
  const allRows = data.presentation_rows ?? [];
  const rows = printable ? allRows.filter(row => row.kind !== "detail") : allRows;
  const relatedAccounts = data.related_accounts ?? [];
  const accounts = selectRelatedAccounts(relatedAccounts, selected);
  const codes = new Map(relatedAccounts.map(account => [account.account_id, account.account_code]));
  const categories = new Map(allRows.filter(row => row.kind === "category").map(row => [row.key, row.label]));
  const labelFor = (row: PresentationRow) => profitLossLabel(row.key, row.label, row.kind, categories);

  const link = (account: RelatedAccount, period: Period, sourceDepartment?: number) => {
    const query = new URLSearchParams({ date_from: `${asOf.slice(0, 4)}-${period === "YTD" ? "01" : asOf.slice(5, 7)}-01`, date_to: asOf, account_id: String(account.account_id) });
    for (const key of ["location_id", "business_unit_id", "department_id"] as const) {
      if (data.scope[key] != null) query.set(key, String(data.scope[key]));
    }
    if (sourceDepartment != null) query.set("department_id", String(sourceDepartment));
    return `/general-ledger?${query}`;
  };

  const separatePeriodHeader = periods.length > 1;
  const header = (withCode = false) => <>
    <tr>
      {withCode && <th scope="col" rowSpan={separatePeriodHeader ? 2 : 1} className="report-account-code text-left">Code</th>}
      <th scope="col" rowSpan={separatePeriodHeader ? 2 : 1} className="account text-left">Account</th>
      {separatePeriodHeader ? periods.map(period => <th key={period} scope="colgroup" colSpan={metrics.length} className="text-center">{period}</th>)
        : metrics.map(metric => <th key={metric} scope="col" className="amount text-right tabular-nums"
          title={data.periods?.[periods[0]]?.[metric]?.join(" – ")}>{profitLossMetricNames[metric]}</th>)}
    </tr>
    {separatePeriodHeader && <tr>{periods.flatMap(period => metrics.map(metric =>
      <th key={`${period}-${metric}`} scope="col" className="amount text-right tabular-nums"
        title={data.periods?.[period]?.[metric]?.join(" – ")}>{profitLossMetricNames[metric]}</th>))}</tr>}
  </>;

  return <>
    <div className={printable ? "" : "workspace-profit-table profit-loss-sheet"}>
      <table className={`profit-loss-table w-full text-xs ${printable ? "" : "whitespace-nowrap"}`}>
        <colgroup><col className="profit-col-desc" />{periods.flatMap(period => metrics.map(metric => <col key={`${period}-${metric}`} className="profit-col-amount" />))}</colgroup>
        <thead className={printable ? "" : "sticky top-0 z-10"}>{header()}</thead>
        <tbody>{rows.map(row => {
          const label = labelFor(row);
          const code = row.kind === "detail" && row.account_ids.length === 1 ? codes.get(row.account_ids[0]) : undefined;
          const style = row.key === "NOP" ? "bottom-line" : row.kind;
          return <tr key={row.key} className={`profit-row-${style}`}>
            <td className="account text-left">
              {code && <span className="profit-account-code">{code}</span>}
              {printable ? label : <button type="button" title={label} className="max-w-full truncate align-bottom hover:underline"
                onClick={() => setSelected(row)} aria-label={`Show accounts for ${label}`}>{label}</button>}
            </td>
            {periods.flatMap(period => metrics.map(metric => {
              const value = worksheetAmount(row.periods[period], metric);
              return <td key={`${period}-${metric}`} className={`amount text-right tabular-nums ${amountClass(value, metric)}`}
                title={value == null ? "Data unavailable" : undefined}>{worksheetMoney(value)}</td>;
            }))}
          </tr>;
        })}</tbody>
      </table>
    </div>
    {!printable && <Dialog open={selected !== null} onOpenChange={open => { if (!open) setSelected(null); }}>
      <DialogContent className="report-drilldown-dialog workspace-drilldown">
        <DialogTitle className="shrink-0 border-b px-4 py-3 pr-14 font-semibold">{selected && labelFor(selected)}</DialogTitle>
        <DialogDescription className="sr-only">Related accounts and comparative amounts. Select an amount to open the General Ledger.</DialogDescription>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <table className="profit-loss-table w-full whitespace-nowrap text-xs">
            <thead className="sticky top-0 z-10">{header(true)}</thead>
            <tbody>{accounts.map(account => <tr key={account.presentation_key ?? account.account_id} className="profit-row-detail">
              <td className="report-account-code text-slate-500 tabular-nums">{account.account_code}</td>
              <td title={account.coa_account_name ?? account.account_name}>
                {account.account_name}
                {account.source_departments?.length ? <span className="ml-2 inline-flex gap-2 font-normal">{account.source_departments.map(source =>
                  <Link key={source.id} className="underline decoration-slate-300 hover:decoration-current" to={link(account, periods[0] ?? "MTD", source.id)}
                    title="Open recorded department ledger">{source.name}</Link>)}</span> : null}
                {account.legacy_codes?.length ? <span className="ml-2 font-normal text-slate-500">{account.legacy_codes.join(", ")}</span> : null}
                {onMapAccount && <button type="button" className="ml-2 text-[10px] font-medium text-slate-500 underline decoration-dotted"
                  aria-label={`COA Mapping for ${account.account_name}`} onClick={() => { setSelected(null); onMapAccount(account); }}>Map Account</button>}
              </td>
              {periods.flatMap(period => metrics.map(metric => {
                const value = worksheetAmount(account.periods[period], metric);
                const effect = value == null ? value : Number(value) * contribution(account, selected);
                return <td key={`${period}-${metric}`} className={`amount text-right tabular-nums ${amountClass(effect, metric)}`}>
                  {account.source_departments?.length ? worksheetMoney(effect) : <Link className="hover:underline"
                    title={account.source_slice ? "Open full account ledger" : "Open General Ledger"} to={link(account, period)}>{worksheetMoney(effect)}</Link>}
                </td>;
              }))}
            </tr>)}</tbody>
          </table>
          {accounts.length === 0 && <p className="py-4 text-sm text-slate-500">No related accounts configured.</p>}
        </div>
      </DialogContent>
    </Dialog>}
  </>;
}
