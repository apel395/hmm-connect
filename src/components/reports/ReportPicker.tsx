import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Check, ChevronDown, FileBarChart, Search } from "lucide-react";
import useAuthStore from "@/store/auth";
import { REPORT_GROUPS, availableReports, type ReportCatalogEntry } from "./reportCatalog";

/** Compact, searchable, permission-filtered report switcher used in report toolbars. */
export default function ReportPicker({ className = "" }: { className?: string }) {
  const user = useAuthStore((state) => state.user);
  const navigate = useNavigate();
  const location = useLocation();
  const reports = useMemo(() => availableReports(user), [user]);
  const currentPath = `${location.pathname}${location.search}`;
  const current = reports.find((report) => {
    const [path, query] = report.url.split("?");
    if (path !== location.pathname) return false;
    if (!query) return true;
    return [...new URLSearchParams(query)].every(([key, value]) => new URLSearchParams(location.search).get(key) === value);
  }) ?? reports.find((report) => report.url.split("?")[0] === location.pathname);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return reports.filter((report) =>
      !needle || `${report.label} ${report.group} ${report.description} ${(report.keywords ?? []).join(" ")}`.toLowerCase().includes(needle),
    );
  }, [reports, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => { setActiveIndex(0); }, [query]);
  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);

  const choose = (report: ReportCatalogEntry) => {
    setOpen(false);
    navigate(report.url);
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter" && filtered[activeIndex]) {
      event.preventDefault();
      choose(filtered[activeIndex]);
    }
  };

  return (
    <div className={`report-picker ${className}`.trim()} ref={rootRef}>
      <button
        type="button"
        className="report-picker-trigger"
        aria-label="Choose report"
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Choose report"
        onClick={() => setOpen((value) => !value)}
      >
        <FileBarChart size={13} aria-hidden="true" />
        <span className="report-picker-prefix">Reports</span>
        <span className="report-picker-separator" aria-hidden="true" />
        <span className="report-picker-label">{current?.label ?? "Select report"}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div className="report-picker-popover">
          <div className="report-picker-search">
            <Search size={13} aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              aria-label="Search report list"
              placeholder="Search reports…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
            />
          </div>
          <div className="report-picker-list" role="listbox" aria-label="Reports">
            {REPORT_GROUPS.map((group) => {
              const entries = filtered.filter((report) => report.group === group);
              if (!entries.length) return null;
              return (
                <div key={group} role="group" aria-label={`${group} reports`}>
                  <div className="report-picker-group">{group}</div>
                  {entries.map((report) => {
                    const active = filtered[activeIndex]?.id === report.id;
                    const selected = report.id === current?.id;
                    return (
                      <button
                        key={report.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`report-picker-option${active ? " is-active" : ""}`}
                        onMouseEnter={() => setActiveIndex(filtered.findIndex((entry) => entry.id === report.id))}
                        onClick={() => choose(report)}
                      >
                        <span className="min-w-0">
                          <strong>{report.label}</strong>
                          <small>{report.description}</small>
                        </span>
                        {selected && <Check size={14} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {!filtered.length && <p className="report-picker-empty">No report matches “{query}”.</p>}
          </div>
          <span className="sr-only" data-current-report={currentPath} />
        </div>
      )}
    </div>
  );
}
