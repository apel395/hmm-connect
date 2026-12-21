import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router-dom";
import Dialog, { DialogContent, DialogTitle, DialogDescription } from "../../../components/ui/Dialog";
import type { Amounts, Period, Report } from "./FinancialReportPage";
import { formatMoney } from "@/utils/formatMoney";
import { selectRelatedAccounts, contribution } from "./reportAttribution";

export type PresentationRow = { key: string; label: string; kind: "category" | "detail" | "subtotal"; account_ids: number[]; member_keys?: string[]; periods: Record<Period, Amounts> };
export type RelatedAccount = { source_departments?: {id: number; name: string}[]; presentation_key?: string; coa_account_name?: string; legacy_codes?: string[]; source_slice?: boolean; account_id: number; account_code: string; account_name: string; category: string; periods: Record<Period, Amounts> };
export type ComparisonKey = "last_year" | "last_month" | "budget" | "none" | "all";

const metrics = ["current", "budget", "last_month", "last_year", "variance"] as const;
const names = ["Current", "Budget", "Last month", "Last year", "Variance"];
const comparisonLabels: Record<ComparisonKey, string> = {
  last_year: "Last year",
  last_month: "Last month",
  budget: "Budget",
  none: "",
  all: "",
};
const comparisonMetric: Record<Exclude<ComparisonKey, "none" | "all">, keyof Amounts> = {
  last_year: "last_year",
  last_month: "last_month",
  budget: "budget",
};
/** English presentation labels for the management P&L categories returned by the ledger. */
const englishLabels: Record<string, string> = {
  REVENUE: "Revenue",
  COST_OF_REVENUE: "Cost of Revenue",
  OPERATING_PAYROLL: "Operating Payroll",
  OPERATING_EXPENSE: "Operating Expenses",
  OVERHEAD_PAYROLL: "Overhead Payroll",
  OVERHEAD_EXPENSE: "Overhead Expenses",
  NONOPERATING_INCOME: "Non-operating Income",
  UNDER_EXPENSE: "Other Expenses",
  UNCLASSIFIED: "Unclassified Expenses",
  OPERATIONAL_SALARY: "Operating Payroll",
  OPERATIONAL_EXPENSE: "Operating Expenses",
  OVERHEAD_SALARY: "Overhead Payroll",
  GOI: "Gross Operating Income",
  GOP: "Gross Operating Profit",
  NOP: "Net Operating Profit",
  TOTAL_DEDUCTIONS: "Total Deductions",
};
const displayLabel = (row: PresentationRow) => englishLabels[row.key] ?? row.label;
const money = (value: string | number | null | undefined) => {
  if (value == null || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return amount < 0 ? `(${formatMoney(Math.abs(amount))})` : formatMoney(amount);
};
const varianceMoney = (value: string | number | null | undefined) => {
  if (value == null || value === "") return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount === 0) return "—";
  return amount < 0 ? `(${formatMoney(Math.abs(amount))})` : formatMoney(amount);
};
const negative = (value: string | number | null | undefined) => value != null && Number(value) < 0;

export default function ProfitLossTable({ data, periods, asOf, printable = false, onMapAccount, comparison = "last_year" }: {
  data: Report;
  periods: Period[];
  asOf: string;
  printable?: boolean;
  onMapAccount?: (account: RelatedAccount) => void;
  comparison?: ComparisonKey;
}) {
  const [selected, setSelected] = useState<PresentationRow | null>(null);
  const rows = data.presentation_rows ?? [];
  const accounts = selectRelatedAccounts(data.related_accounts ?? [], selected);
  const link = (account: RelatedAccount, period: Period, sourceDepartment?: number) => {
    const query = new URLSearchParams({ date_from: `${asOf.slice(0,4)}-${period === "YTD" ? "01" : asOf.slice(5,7)}-01`, date_to: asOf, account_id: String(account.account_id) });
    for (const key of ["location_id", "business_unit_id", "department_id"] as const) if (data.scope[key] != null) query.set(key, String(data.scope[key]));
    if (sourceDepartment != null) query.set("department_id", String(sourceDepartment));
    return `/general-ledger?${query}`;
  };
  const header = (withCode = false) => <><tr>{withCode && <th rowSpan={2} className="report-account-code px-2 py-1 text-left">Code</th>}<th className="account px-2 py-1 text-left" rowSpan={2}>Description</th>{periods.map(period => <th key={period} colSpan={metrics.length} className="px-2 py-1">{period}</th>)}</tr><tr>{periods.flatMap(period => names.map(name => <th key={`${period}-${name}`} className="amount px-2 py-1 text-right">{name}</th>))}</tr></>;

  const columnCount = comparison === "all" ? metrics.length : comparison === "none" ? 1 : 3;
  const columns = <colgroup><col className="profit-col-desc" />{periods.flatMap(period => Array.from({ length: columnCount }, (_, index) => <col key={`${period}-${index}`} className="profit-col-amount" />))}</colgroup>;
  const comparisonAvailable = (period: Period, metric: keyof Amounts) => data.comparison_available?.[period]?.[metric] !== false;

  const amountCell = (key: string, value: string | number | null | undefined, variance = false) => (
    <td key={key} className={`amount px-2 py-1 text-right tabular-nums ${negative(value) ? "pl-negative" : ""}`}>{variance ? varianceMoney(value) : money(value)}</td>
  );

  const valueCells = (row: PresentationRow): ReactNode[] => periods.flatMap(period => {
    const current = row.periods?.[period]?.current;
    if (comparison === "all") {
      return metrics.map(metric => amountCell(`${period}-${metric}`, row.periods?.[period]?.[metric]));
    }
    const cells: ReactElement[] = [amountCell(`${period}-current`, current)];
    if (comparison !== "none") {
      const metric = comparisonMetric[comparison];
      const compareValue = comparisonAvailable(period, metric) ? row.periods?.[period]?.[metric] : null;
      const variance = current == null || compareValue == null ? null : Number(current) - Number(compareValue);
      cells.push(
        amountCell(`${period}-compare`, compareValue),
        amountCell(`${period}-variance`, variance, true),
      );
    }
    return cells;
  });

  const netProfitFor = (period: Period, metric: keyof Amounts) => {
    const revenue = data.section_totals?.REVENUE?.[period]?.[metric];
    const cost = data.section_totals?.COST_OF_REVENUE?.[period]?.[metric];
    const expenses = data.section_totals?.EXPENSES?.[period]?.[metric];
    if (revenue == null || cost == null || expenses == null) return null;
    return Number(revenue) - Number(cost) - Number(expenses);
  };
  const netProfitCells = periods.flatMap(period => {
    const current = netProfitFor(period, "current");
    if (comparison === "all") {
      return metrics.map(metric => amountCell(`${period}-${metric}`, netProfitFor(period, metric)));
    }
    const cells: ReactElement[] = [amountCell(`${period}-current`, current)];
    if (comparison !== "none") {
      const metric = comparisonMetric[comparison];
      const compareValue = comparisonAvailable(period, metric) ? netProfitFor(period, metric) : null;
      const variance = current == null || compareValue == null ? null : current - compareValue;
      cells.push(
        amountCell(`${period}-compare`, compareValue),
        amountCell(`${period}-variance`, variance, true),
      );
    }
    return cells;
  });

  const categoryLabel = (row: PresentationRow) => printable
    ? displayLabel(row)
    : <button type="button" className="max-w-full truncate text-left hover:underline" onClick={() => setSelected(row)} aria-label={`Show accounts for ${row.label}`}>{displayLabel(row)}</button>;
  const categoryHeader = (row: PresentationRow) => <tr key={row.key} className="group pl-section-row">
    <td colSpan={1 + periods.length * columnCount} className="account px-2 py-1">{categoryLabel(row)}</td>
  </tr>;
  const categorySingleRow = (row: PresentationRow) => <tr key={row.key} className="group pl-section-row pl-total-row">
    <td className="account max-w-0 truncate px-2 py-1">{categoryLabel(row)}</td>
    {valueCells(row)}
  </tr>;
  const detailRow = (row: PresentationRow) => <tr key={row.key} className="pl-detail-row">
    <td className="account max-w-0 truncate px-2 py-1 text-slate-700" title={row.label}>{row.label}</td>
    {valueCells(row)}
  </tr>;
  const totalRow = (row: PresentationRow, label: string, className: string) => <tr key={`${row.key}-total`} className={`total ${className}`}>
    <td className="account px-2 py-1">{label}</td>
    {valueCells(row)}
  </tr>;

  const hasNop = rows.some(row => row.key === "NOP" && row.kind === "subtotal");
  const computedNetProfit = periods.flatMap(period => metrics.map(metric => netProfitFor(period, metric)));
  const showNetProfit = !hasNop && computedNetProfit.some(value => value != null);

  const bodyRows: ReactNode[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row.kind === "category") {
      const details: PresentationRow[] = [];
      let next = index + 1;
      while (next < rows.length && rows[next].kind === "detail") {
        details.push(rows[next]);
        next += 1;
      }
      if (details.length === 0) {
        bodyRows.push(categorySingleRow(row));
      } else {
        bodyRows.push(<Fragment key={row.key}>
          {categoryHeader(row)}
          {details.map(detailRow)}
          {totalRow(row, `Total ${displayLabel(row)}`, "pl-total-row")}
        </Fragment>);
      }
      index = next - 1;
    } else if (row.kind === "detail") {
      bodyRows.push(detailRow(row));
    } else {
      const isBottomLine = row.key === "NOP";
      bodyRows.push(totalRow(row, displayLabel(row), isBottomLine ? "grand-total pl-net-profit" : `pl-subtotal-row${row.key === "GOP" || row.key === "GOI" ? " pl-subtotal-strong" : ""}`));
    }
  }

  const headings = comparison === "all" ? names : comparison === "none" ? ["Current"] : ["Current", comparisonLabels[comparison], "Variance"];
  const title = comparison === "all" ? null : comparison === "none" ? "Current" : `${comparisonLabels[comparison]} & variance`;

  return <><div className={printable ? "" : "workspace-profit-table pl-profit-table"}><table className={`w-full text-xs ${printable ? "" : "pl-statement-table whitespace-nowrap"}`}>{columns}<thead className={printable ? "" : "sticky top-0 z-10"}><tr>
    <th rowSpan={2} className="account pl-description-heading px-2 py-1 text-left">Description</th>
    {periods.map(period => <th key={period} colSpan={columnCount} className="pl-period-heading px-2 py-1 text-center">{period}</th>)}
  </tr><tr>
    {periods.flatMap(period => headings.map((heading, index) => <th key={`${period}-${heading}-${index}`} className="amount px-2 py-1 text-right">{heading}</th>))}
  </tr></thead><tbody>
    {bodyRows}
    {showNetProfit && <tr className="grand-total pl-net-profit">
      <td className="account px-2 py-1">Net Profit / (Loss)</td>
      {netProfitCells}
    </tr>}
  </tbody></table>{title && !printable ? <span className="sr-only">{title}</span> : null}</div>
  {!printable && <Dialog open={selected !== null} onOpenChange={open => { if (!open) setSelected(null); }}><DialogContent className="report-drilldown-dialog workspace-drilldown"><DialogTitle className="shrink-0 border-b px-4 py-3 pr-14 font-semibold">{selected ? displayLabel(selected) : ""}</DialogTitle><DialogDescription className="sr-only">Related accounts and comparative amounts. Select an amount to open the General Ledger.</DialogDescription><div className="min-h-0 flex-1 overflow-auto px-4 pb-4"><table className="table-standard w-full whitespace-nowrap text-xs"><thead className="sticky top-0 bg-slate-100">{header(true)}</thead><tbody>{accounts.map(account => <tr key={account.presentation_key ?? account.account_id} className="border-b"><td className="report-account-code px-2 py-1">{account.account_code}</td><td className="px-2 py-1" title={account.coa_account_name ?? account.account_name}>{account.account_name}{account.source_departments?.length ? <span className="ml-2 inline-flex gap-2 font-normal">{account.source_departments.map(source => <Link key={source.id} className="text-emerald-700 hover:underline" to={link(account, periods[0] ?? "MTD", source.id)} title={`Open recorded ${source.name} ledger`}>{source.name}</Link>)}</span> : null}{account.legacy_codes?.length ? <span className="ml-2 font-normal text-slate-500">{account.legacy_codes.join(", ")}</span> : null}{onMapAccount && <button type="button" className="ml-2 text-[10px] font-medium text-slate-500 underline decoration-dotted hover:text-emerald-700" title={`COA Mapping for ${account.account_name}`} aria-label={`COA Mapping for ${account.account_name}`} onClick={() => { setSelected(null); onMapAccount(account); }}>Map COA</button>}</td>{periods.flatMap(period => metrics.map(metric => {
    const value = account.periods[period][metric];
    const effect = value == null ? value : Number(value) * contribution(account, selected);
    return <td key={`${period}-${metric}`} className={`px-2 py-1 text-right tabular-nums ${Number(effect) < 0 ? "pl-negative" : ""}`}>{account.source_departments?.length ? money(effect) : <Link className="hover:underline" title={account.source_slice ? "Open full COA ledger" : "Open General Ledger"} to={link(account, period)}>{money(effect)}</Link>}</td>;
  }))}</tr>)}</tbody></table>{accounts.length === 0 && <p className="py-4 text-sm text-slate-500">No related accounts configured.</p>}</div></DialogContent></Dialog>}
  </>;
}
