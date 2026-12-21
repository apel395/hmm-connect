import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import api from "@/api/client";
import PageHeader from "@/components/common/PageHeader";
import ReportPicker from "@/components/reports/ReportPicker";
import { ExportButton } from "@/components/common/ReportActions";
import PrintPreviewButton from "@/components/print/PrintPreviewButton";
import Button from "@/components/ui/Button";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import { listLocations } from "@/modules/admin/organization/api";
import { apiErrorMessage } from "@/utils/apiError";
import { formatMoney } from "@/utils/formatMoney";

const tabs = {
  position: "Statement of Financial Position",
  income: "Statement of Comprehensive Income",
  equity: "Statement of Changes in Equity",
  cash: "Statement of Cash Flows",
} as const;
type ReportKey = keyof typeof tabs;
type Row = { key: string; label: string; kind: "section" | "detail" | "total" | "grand"; values: (string | null)[] };
type Statement = { title: string; columns: string[]; rows: Row[] };
type Report = {
  as_of_date: string;
  comparative_date: string;
  scope_label: string;
  reports: Record<ReportKey, Statement>;
  notices: string[];
};
const endpoint = "/financial-reports/annual-statements";
const formatDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const displayDate = (date: string) => formatDate.format(new Date(date));
const jakartaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", dateStyle: "short" })
  .format(new Date());
const amountLabel = (value: string | null) => {
  if (value === null) return "—";
  const amount = Number(value);
  return amount < 0 ? `(${formatMoney(-amount)})` : formatMoney(amount);
};

function StatementTable({ statement, compact = false }: { statement: Statement; compact?: boolean }) {
  if (!statement.rows.length) return <Empty title="No data available" description="Choose a period or location with posted ledger entries." />;

  const padding = compact ? "px-2 py-1" : "px-3 py-2";
  const rowClass: Record<Row["kind"], string> = {
    section: "bg-slate-100 font-semibold text-slate-900",
    detail: "text-slate-700",
    total: "border-t border-slate-300 font-semibold text-slate-900",
    grand: "border-y-2 border-emerald-800 bg-emerald-50 font-bold text-emerald-950",
  };
  return <div className="overflow-auto print:overflow-visible">
    <table className="annual-statement-table w-full border-collapse text-sm">
      <thead className="sticky top-0 bg-white print:static">
        <tr className="border-b border-slate-300">
          <th scope="col" className={`min-w-56 text-left ${padding}`}>Description</th>
          {statement.columns.map(column => <th key={column} scope="col" className={`whitespace-nowrap text-right ${padding}`}>{column}</th>)}
        </tr>
      </thead>
      <tbody>
        {statement.rows.map(row => <tr key={row.key} className={rowClass[row.kind]}>
          {row.kind === "section"
            ? <th colSpan={statement.columns.length + 1} className={`text-left ${padding}`}>{row.label}</th>
            : <>
              <th scope="row" className={`text-left ${padding} ${row.kind === "detail" ? "font-normal" : ""}`}>{row.label}</th>
              {row.values.map((value, index) => <td key={statement.columns[index]} className={`whitespace-nowrap text-right tabular-nums ${padding}`}>{amountLabel(value)}</td>)}
            </>}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function ReportNotices({ report }: { report: Report }) {
  if (!report.notices.length) return null;
  return <ul className="list-disc space-y-1 rounded border border-amber-200 bg-amber-50 py-2 pl-7 pr-3 text-xs text-amber-950">
    {report.notices.map(notice => <li key={notice}>{notice}</li>)}
  </ul>;
}

export default function AnnualFinancialStatementsPage({ printable = false }: { printable?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get("statement");
  const active = selected && Object.hasOwn(tabs, selected) ? selected as ReportKey : "position";
  const asOf = searchParams.get("as_of_date") || jakartaToday();
  const locationId = searchParams.get("location_id") || "";
  const params = { as_of_date: asOf, location_id: locationId || undefined };
  const query = useQuery({
    queryKey: ["financial-reports", "annual-statements", params],
    queryFn: async () => (await api.get<Report>(endpoint, { params })).data,
  });
  const locations = useQuery({
    queryKey: ["annual-statement-locations"],
    queryFn: () => listLocations({ is_active: true, assigned_only: true }),
    enabled: !printable,
  });
  const download = useMutation({
    mutationFn: async () => {
      const response = await api.get<Blob>(endpoint, { params: { ...params, export: true }, responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `financial-statements-${asOf}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onError: error => toast.error(apiErrorMessage(error, "Unable to download the Excel report.")),
  });
  const report = query.data;
  const statement = report?.reports[active];
  const printParams = new URLSearchParams(searchParams);
  printParams.set("as_of_date", asOf);
  printParams.set("statement", active);
  const content = query.isPending ? <Loading message="Loading report…" />
    : query.isError ? <div role="alert" className="rounded border border-red-200 p-3 text-sm text-red-700">
      {apiErrorMessage(query.error, "Report could not be loaded.")}
    </div> : null;

  if (printable) {
    if (!report || !statement) return <div data-print-ready="false">{content}</div>;
    return <article className="print-document mx-auto bg-white p-6 print:p-0" data-print-ready="true">
      <style>{`@page { size: A4 ${active === "equity" ? "landscape" : "portrait"}; margin: 12mm; }
        @media print {
          .annual-statement-table th { min-width: 0; }
          .annual-statement-table thead { display: table-header-group; }
          .annual-statement-table tr { break-inside: avoid; }
        }`}</style>
      <header className="mb-4 border-b border-slate-800 pb-3 text-sm">
        <div className="font-semibold">PT MUTIARA MERDEKA HOTEL</div>
        <h1 className="text-base font-bold uppercase">{statement.title}</h1>
        <p>{active === "position" ? "As of" : "For the period ended"} {displayDate(report.as_of_date)} and {displayDate(report.comparative_date)}</p>
        <p>{report.scope_label} · Presented in Rupiah (IDR)</p>
      </header>
      <StatementTable statement={statement} compact />
      <div className="mt-3"><ReportNotices report={report} /></div>
    </article>;
  }

  return <DataWorkspace area="Reports" className="data-first">
    <PageHeader title="Financial Statements" description={report ? `${report.scope_label} · Rupiah (IDR)` : undefined}
      actions={<>
        <ReportPicker />
        <ExportButton format="excel" label="Excel" disabled={!report} loading={download.isPending} onClick={() => download.mutate()} />
        {report && <PrintPreviewButton src={`/reports/financial-statements/print?${printParams}`}
          title={statement?.title || "Financial Statements"} label="Print" ariaLabel="Print report" />}
      </>} />
    <ReportFilters key={`${asOf}:${locationId}`} asOf={asOf} locationId={locationId} locations={locations.data || []}
      onApply={(date, location) => {
        const next = new URLSearchParams(searchParams);
        next.set("as_of_date", date);
        if (location) next.set("location_id", location);
        else next.delete("location_id");
        setSearchParams(next, { replace: true });
      }} />
    <nav aria-label="Statement type" className="flex flex-wrap gap-1 border-b border-slate-200">
      {Object.entries(tabs).map(([key, label]) => <button type="button" key={key}
        aria-current={active === key ? "page" : undefined}
        className={`border-b-2 px-3 py-2 text-sm ${active === key ? "border-emerald-700 font-semibold text-emerald-800" : "border-transparent text-slate-600 hover:bg-slate-100"}`}
        onClick={() => {
          const next = new URLSearchParams(searchParams);
          next.set("statement", key);
          setSearchParams(next, { replace: true });
        }}>{label}</button>)}
    </nav>
    {content ?? (report && statement && <>
      <ReportNotices report={report} />
      <section className="min-w-0 overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="statement-title">
        <div className="border-b border-slate-200 px-3 py-2">
          <h2 id="statement-title" className="font-semibold">{statement.title}</h2>
          <p className="text-xs text-slate-600">{active === "position" ? "As of" : "For the period ended"} {displayDate(report.as_of_date)} and {displayDate(report.comparative_date)}</p>
        </div>
        <StatementTable statement={statement} compact />
      </section>
    </>)}
  </DataWorkspace>;
}

function ReportFilters({ asOf, locationId, locations, onApply }: {
  asOf: string;
  locationId: string;
  locations: { id: number; name: string }[];
  onApply: (date: string, location: string) => void;
}) {
  const [date, setDate] = useState(asOf);
  const [location, setLocation] = useState(locationId);
  return <form className="df-toolbar print:hidden" aria-label="Financial Statements filters" onSubmit={event => {
    event.preventDefault();
    onApply(date, location);
  }}>
    <label className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-slate-600">Report date
      <input type="date" required min="1900-01-01" value={date} className="df-field"
        onChange={event => setDate(event.target.value)} />
    </label>
    <label className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-slate-600">Location
      <select value={location} className="df-field max-w-64" onChange={event => setLocation(event.target.value)}>
        <option value="">All accessible locations</option>
        {locations.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </label>
    <Button type="submit" size="sm">Show</Button>
  </form>;
}
