import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, FileBarChart, Search } from "lucide-react";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import PageHeader from "@/components/common/PageHeader";
import useAuthStore from "@/store/auth";
import { REPORT_GROUPS, availableReports } from "@/components/reports/reportCatalog";

/** One Reports entry point. Legacy report URLs remain directly reachable. */
export default function ReportsWorkspacePage() {
  const user = useAuthStore((state) => state.user);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState<"All" | (typeof REPORT_GROUPS)[number]>("All");
  const reports = useMemo(() => availableReports(user), [user]);
  const groups = useMemo(() => REPORT_GROUPS.filter((item) => reports.some((report) => report.group === item)), [reports]);
  const query = search.trim().toLowerCase();
  const filtered = useMemo(
    () => reports.filter((report) =>
      (group === "All" || report.group === group) &&
      (!query ||
        `${report.label} ${report.group} ${report.description} ${(report.keywords ?? []).join(" ")}`.toLowerCase().includes(query)),
    ),
    [reports, query, group],
  );
  const filtering = Boolean(query) || group !== "All";

  return (
    <DataWorkspace area="Reports" className="reports-hub data-first">
      <PageHeader
        title="Reports"
        description="Financial, inventory and purchasing reporting in one workspace."
      />
      <div className="df-toolbar print:hidden" aria-label="Report picker">
        <div className="relative flex min-w-[220px] flex-1 items-center">
          <Search size={14} className="pointer-events-none absolute left-2 text-slate-400" aria-hidden="true" />
          <input
            className="df-search w-full pl-7"
            type="search"
            aria-label="Search reports"
            placeholder="Search reports, e.g. profit, stock, supplier…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="reports-hub-filters" role="group" aria-label="Report category">
          {(["All", ...groups] as const).map((item) => (
            <button key={item} type="button" aria-pressed={group === item} className="reports-hub-filter" onClick={() => setGroup(item)}>{item}</button>
          ))}
        </div>
        <span className="whitespace-nowrap text-[11px] text-slate-500">{filtering ? `${filtered.length} of ${reports.length} reports` : `${reports.length} reports available`}</span>
      </div>
      {!reports.length ? (
        <div className="rounded-md border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          No reports are available for your current permissions.
        </div>
      ) : (
        <div className="reports-hub-groups">
          {REPORT_GROUPS.map((group) => {
            const entries = filtered.filter((report) => report.group === group);
            if (!entries.length) return null;
            return (
              <section key={group} aria-label={`${group} reports`} className="workspace-data reports-hub-section">
                <div className="reports-hub-heading">
                  <FileBarChart size={14} aria-hidden="true" />
                  <h2>{group}</h2>
                  <span>{entries.length}</span>
                </div>
                <div className="reports-hub-list">
                  {entries.map((report) => (
                    <Link key={report.id} to={report.url} className="reports-hub-row">
                      <span className="min-w-0">
                        <strong>{report.label}</strong>
                        <small>{report.description}</small>
                      </span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  ))}
                </div>
              </section>
            );
          })}
          {!filtered.length && (
            <div className="rounded-md border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              No report matches “{search}”.
            </div>
          )}
        </div>
      )}
    </DataWorkspace>
  );
}
