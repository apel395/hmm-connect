import BalanceStatus from "./BalanceStatus";
import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import ReportStatisticsTable from "./ReportStatisticsTable";
import ProfitLossTable from "./ProfitLossTable";
import { worksheetMoney } from "./profitLossWorksheet";
import api from "@/api/client";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import useAuthStore from "@/store/auth";
import { apiErrorMessage } from "@/utils/apiError";
import type { Kind, Period, Amounts, Row, Report } from "./FinancialReportPage";

const labels: Record<string, string> = { REVENUE: "Pendapatan", COST_OF_REVENUE: "Beban Pokok", EXPENSES: "Beban", ASSETS: "Aset", LIABILITIES: "Liabilitas", EQUITY: "Ekuitas" };
const metrics: (keyof Amounts)[] = ["current", "budget", "last_month", "last_year", "variance"];
const metricNames = ["Current", "Budget", "Last Month", "Last Year", "Variance"];
const money = (value: string | number | null | undefined) => value == null ? "—" : Number(value).toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (data: Report, sections: string[], period: Period, metric: keyof Amounts) => {
  const values = sections.map(section => data.section_totals[section]?.[period]?.[metric]);
  return values.some(value => value == null) ? null : values.reduce<number>((total, value) => total + Number(value), 0);
};
const profit = (data: Report, period: Period, metric: keyof Amounts) => {
  const revenue = sum(data, ["REVENUE"], period, metric), costs = sum(data, ["COST_OF_REVENUE", "EXPENSES"], period, metric);
  return revenue == null || costs == null ? null : revenue - costs;
};

const css = `
@page { size: A4 landscape; margin: 10mm 10mm 14mm; @bottom-left { content: "MMH-Connect · IDR"; font: 8pt Roboto, Arial, sans-serif; } @bottom-right { content: "Page " counter(page); font: 8pt Roboto, Arial, sans-serif; } }
.statement-print { color:#111; font: 9pt Roboto, Arial, sans-serif; background:white; margin:auto; padding:10mm; }
.statement-header { text-align:center; border-bottom:2px solid #222; margin-bottom:4mm; padding-bottom:3mm; break-inside:avoid; }
.statement-header h1 { font-size:14pt; margin:2mm 0; }.statement-header p { margin:1mm 0; }.statement-company { font-weight:bold; font-size:11pt; }
.statement-print table { width:100%; border-collapse:collapse; font-size:8pt; }.statement-print th,.statement-print td { padding:1.2mm 1mm; vertical-align:top; border-bottom:1px solid #ddd; }
.statement-print th { border-bottom:1px solid #222; }.statement-print thead { display:table-header-group; }.statement-print tr { break-inside:avoid; page-break-inside:avoid; }
.statement-print .amount { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }.statement-print .account { text-align:left; overflow-wrap:anywhere; min-width:45mm; }
.statement-print .group { font-weight:bold; border-top:1px solid #222; background:#f3f3f3; }.statement-print .total { font-weight:bold; border-top:1px solid #222; }.statement-print .grand-total { font-weight:bold; border-top:2px solid #222; border-bottom:3px double #222; }
.statement-t { table-layout:fixed; }.statement-t .gutter { border:0; padding:0; }.statement-t .paired-totals td:not(.gutter) { white-space:nowrap; }.statement-print .comparison-page { break-before:page; page-break-before:always; margin-top:10mm; }
.statement-print .print-meta { font-size:8pt; margin-top:4mm; }.statement-print .period-range { font-size:7pt; font-weight:normal; display:block; white-space:nowrap; }
.statement-summary { display:flex; flex-wrap:wrap; justify-content:space-between; gap:5mm; border-bottom:1px solid #aaa; padding:2mm 0; margin-bottom:3mm; font-size:8pt; }.statement-summary > div { white-space:nowrap; }.statement-summary b { margin-left:2mm; font-variant-numeric:tabular-nums; }
@media print { html,body,#root { background:white!important; margin:0!important; padding:0!important; overflow:visible!important; height:auto!important; }.statement-print { padding:0; }.statement-print .comparison-page { margin-top:0; } }
`;

function ReportHeader({ kind, data, asOf, caption }: { kind: Kind; data: Report; asOf: string; caption?: string }) {
  const isProfitLoss = kind === "PROFIT_LOSS";
  const scope = Object.entries(data.scope).filter(([, value]) => value != null).map(([key]) => data.scope_labels?.[key]).filter(Boolean).join(" · ") || (isProfitLoss ? "Consolidated" : "Konsolidasi");
  return <header className="statement-header"><div className="statement-company">PT. MUTIARA MERDEKA HOTEL</div><h1>{isProfitLoss ? "PROFIT & LOSS" : "NERACA"}{data.header_only ? (isProfitLoss ? " — AUDIT SUMMARY" : " — KAP") : ""}</h1>
    <p>{isProfitLoss ? `Period ending ${asOf}` : `Per ${asOf}`} · {scope} · {isProfitLoss ? "Amounts in IDR" : "Rupiah (IDR)"}</p>{caption ? <p>{caption}</p> : null}</header>;
}

function SectionRows({ data, sections, periods, columns, profitLoss = false }: { data: Report; sections: string[]; periods: Period[]; columns: (keyof Amounts)[]; profitLoss?: boolean }) {
  const sectionLabel = (section: string) => profitLoss ? ({ REVENUE: "Revenue", COST_OF_REVENUE: "Cost of Goods Sold", EXPENSES: "Expenses" }[section] ?? section) : labels[section];
  const amount = profitLoss ? worksheetMoney : money;
  return <>{sections.map(section => <Fragment key={section}>
    <tr className="group"><td colSpan={1 + periods.length * columns.length}>{sectionLabel(section)}</td></tr>
    {data.rows.filter(row => row.section === section).map((row: Row) => <tr key={`${row.account_code}-${row.account_name}`}><td className="account">{row.account_name}</td>{periods.flatMap(period => columns.map(metric => <td className="amount" key={`${period}-${metric}`}>{amount(row.periods[period][metric])}</td>))}</tr>)}
    <tr className="total"><td className="account">Total {sectionLabel(section)}</td>{periods.flatMap(period => columns.map(metric => <td className="amount" key={`${period}-${metric}`}>{amount(data.section_totals[section]?.[period]?.[metric])}</td>))}</tr>
  </Fragment>)}</>;
}

function BalancePositionTable({ data, asOf }: { data: Report; asOf: string }) {
  type Line = { name: string; value?: string | number | null; style?: string };
  const side = (sections: string[]): Line[] => sections.flatMap(section => [
    { name: labels[section], style: "group" },
    ...data.rows.filter(row => row.section === section).map(row => ({ name: row.account_name, value: row.periods.YTD.current })),
    ...(section === "ASSETS" ? [] : [{ name: `Total ${labels[section]}`, value: data.section_totals[section]?.YTD.current, style: "total" }]),
  ]);
  const assets = side(["ASSETS"]), financing = side(["LIABILITIES", "EQUITY"]);
  const cells = (line?: Line) => <><td className={`account ${line?.style ?? ""}`}>{line?.name ?? ""}</td><td className={`amount ${line?.style ?? ""}`}>{line?.value == null ? "" : money(line.value)}</td></>;
  return <table className="statement-t"><colgroup><col style={{width:"31%"}}/><col style={{width:"17%"}}/><col style={{width:"4%"}}/><col style={{width:"31%"}}/><col style={{width:"17%"}}/></colgroup>
    <thead><tr><th className="account">Akun</th><th className="amount">Saldo per {asOf}</th><th className="gutter"/><th className="account">Akun</th><th className="amount">Saldo per {asOf}</th></tr></thead>
    <tbody>{Array.from({length:Math.max(assets.length,financing.length)}, (_, index) => <tr key={index}>{cells(assets[index])}<td className="gutter"/>{cells(financing[index])}</tr>)}
      <tr className="grand-total paired-totals"><td>Total Aset</td><td className="amount">{money(sum(data,["ASSETS"],"YTD","current"))}</td><td className="gutter"/><td>Total Liabilitas + Ekuitas</td><td className="amount">{money(sum(data,["LIABILITIES","EQUITY"],"YTD","current"))}</td></tr>
    </tbody>
  </table>;
}

export function FinancialStatementPrint({ kind, data, asOf, printedBy }: { kind: Kind; data: Report; asOf: string; printedBy?: string }) {
  const comparisons = [...metrics, "movement" as const];
  const metadata = <div className="print-meta">{printedBy ? `${kind === "PROFIT_LOSS" ? "Printed by" : "Dicetak oleh"} ${printedBy} · ` : ""}{new Date().toLocaleString(kind === "PROFIT_LOSS" ? "en-GB" : "id-ID")} · MMH-Connect</div>;
  return <article className="statement-print print-document" data-print-ready="true"><style>{kind === "BALANCE_SHEET" && data.header_only ? css.replace("A4 landscape", "A4 portrait") : css}</style><ReportHeader kind={kind} data={data} asOf={asOf} />
    {kind === "BALANCE_SHEET" && <div className="statement-summary">{["ASSETS", "LIABILITIES", "EQUITY"].map(section => <div key={section}>{labels[section]}<b>{money(data.section_totals[section]?.YTD.current)}</b></div>)}<BalanceStatus control={data.balance_control} /></div>}
    {kind === "PROFIT_LOSS" && <ReportStatisticsTable data={data.statistics} periods={["MTD","YTD"]} printable />}
    {kind === "PROFIT_LOSS" ? data.presentation_rows ? <ProfitLossTable data={data} periods={["MTD", "YTD"]} asOf={asOf} printable /> : <table><thead><tr><th className="account" rowSpan={2}>Account</th>{(["MTD", "YTD"] as const).map(period => <th key={period} colSpan={metrics.length}>{period}<span className="period-range">{data.periods[period].current?.join(" — ")}</span></th>)}</tr><tr>{["MTD", "YTD"].flatMap(period => metricNames.map(name => <th className="amount" key={`${period}-${name}`}>{name}</th>))}</tr></thead><tbody>
      <SectionRows data={data} sections={["REVENUE", "COST_OF_REVENUE", "EXPENSES"]} periods={["MTD", "YTD"]} columns={metrics} profitLoss />
      <tr className="grand-total"><td>Profit / (Loss)</td>{(["MTD", "YTD"] as const).flatMap(period => metrics.map(metric => <td className="amount" key={`${period}-${metric}`}>{worksheetMoney(profit(data, period, metric))}</td>))}</tr>
    </tbody></table> : <>
      <BalancePositionTable data={data} asOf={asOf} />
      {metadata}
      {!data.header_only && (["MTD", "YTD"] as const).map(period => <section className="comparison-page" key={period}><ReportHeader kind={kind} data={data} asOf={asOf} caption={`Perbandingan ${period}`} /><table><thead><tr><th className="account">Akun</th>{[...metricNames, "Movement"].map((name, i) => <th className="amount" key={name}>{name}{data.periods[period][comparisons[i]] ? <span className="period-range">{data.periods[period][comparisons[i]].join(" — ")}</span> : null}</th>)}</tr></thead><tbody><SectionRows data={data} sections={["ASSETS", "LIABILITIES", "EQUITY"]} periods={[period]} columns={comparisons} /><tr className="grand-total"><td>Total Liabilitas + Ekuitas</td>{comparisons.map(metric => <td key={metric} className="amount">{money(sum(data, ["LIABILITIES", "EQUITY"], period, metric))}</td>)}</tr></tbody></table>{metadata}</section>)}
    </>}{kind === "PROFIT_LOSS" ? metadata : null}
  </article>;
}

export default function FinancialReportPrintPage({ kind }: { kind: Kind }) {
  const [search] = useSearchParams();
  const user = useAuthStore(state => state.user);
  const params = Object.fromEntries(search);
  const asOf = search.get("as_of_date") || new Date().toLocaleDateString("en-CA");
  const query = useQuery({ queryKey: ["financial-report-print", kind, params], queryFn: async () => (await api.get<Report>("/financial-reports/comparison", { params: { ...params, report_type: kind, as_of_date: asOf, department_tables: false, report_scope: kind === "PROFIT_LOSS" ? search.get("report_scope") || "CONSOLIDATED" : undefined } })).data });
  if (query.isPending) return <div data-print-ready="false"><Loading message="Loading report…" /></div>;
  if (query.isError) return <div data-print-ready="false" role="alert" className="p-6 text-sm text-red-700">{apiErrorMessage(query.error, "Report could not be loaded. Close this preview and try again.")}</div>;
  if (!query.data) return <div data-print-ready="false"><Empty title="Report unavailable" description="Close this preview and try again." /></div>;
  const rows = [...(query.data.rows ?? []), ...(query.data.presentation_rows ?? [])];
  if (!rows.length) return <div data-print-ready="true"><Empty title="No report lines" description="No posted balances match these filters." /></div>;
  return <FinancialStatementPrint kind={kind} data={query.data} asOf={asOf} printedBy={user?.full_name || user?.username} />;
}
