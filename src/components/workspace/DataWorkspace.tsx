import { useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { DataWorkspaceContext, type WorkspaceArea } from "./dataWorkspaceContext";

/** Opt-in screen layout. Print and accounting data remain owned by each module. */
export default function DataWorkspace({ area, children, className = "", defaultDensity = "dense" }: {
  area: WorkspaceArea;
  children: ReactNode;
  className?: string;
  defaultDensity?: "dense" | "compact";
}) {
  const [dense, setDense] = useState(() => {
    try {
      const saved = localStorage.getItem("mmh-workspace-density");
      if (saved === "dense") return true;
      if (saved === "compact") return false;
      return defaultDensity !== "compact";
    } catch { return defaultDensity !== "compact"; }
  });
  const toggleDensity = () => setDense(current => {
    const next = !current;
    try { localStorage.setItem("mmh-workspace-density", next ? "dense" : "compact"); }
    catch { /* Storage can be unavailable in a private browser. */ }
    return next;
  });
  // GL, Balance Sheet and P&L already define their own compact worksheet layout.
  const classes = new Set(className.split(/\s+/).filter(Boolean));
  const customLayout = classes.has("gl-data-first") || classes.has("balance-sheet-workspace") || classes.has("pl-report-workspace");
  classes.add("data-workspace");
  if (!customLayout) classes.add("data-first");
  // Shared compact GL-style desktop layout for every Inventory module screen. Stock uses its own worksheet class.
  if (area === "Inventory") classes.add("inventory-module-workspace");
  return <DataWorkspaceContext.Provider value={{ area, dense, toggleDensity }}>
    <section className={[...classes].join(" ")} data-density={dense ? "dense" : "compact"} aria-label={`${area} workspace`}>
      {children}
    </section>
  </DataWorkspaceContext.Provider>;
}

/** Secondary controls take no table space until requested; values stay mounted. */
export function WorkspaceFilters({ children, label = "Filters", context }: {
  children: ReactNode;
  label?: string;
  context?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <div className="workspace-filter-panel print:hidden">
    <div className="workspace-filter-heading">
      <span className="min-w-0 truncate text-xs text-slate-500">{context}</span>
      <button type="button" className="workspace-tool" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal size={16}/></button>
    </div>
    <div hidden={!open} className="workspace-filter-fields">{children}</div>
  </div>;
}
