import { NavLink, useLocation, useNavigate } from "react-router-dom";
import JournalListPage from "./JournalListPage";
import GeneralLedgerPage from "@/modules/finance/general-ledger/GeneralLedgerPage";
import TrialBalancePage from "@/modules/finance/trial-balance/TrialBalancePage";

type Section = "journal" | "general-ledger" | "trial-balance";

const tabs = [
  { key: "journal" as const, label: "Journal", to: "/journal", exact: true },
  { key: "general-ledger" as const, label: "General Ledger", to: "/journal/general-ledger" },
  { key: "trial-balance" as const, label: "Trial Balance", to: "/journal/trial-balance" },
];

export default function JournalWorkspacePage({ section }: { section: Section }) {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div className="workspace-accounting-shell">
      <nav className="workspace-accounting-nav print:hidden" aria-label="Accounting modules">
        <div className="workspace-accounting-tabs">
          {tabs.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end={tab.exact} className={({ isActive }) => isActive ? "is-active" : ""}>
              {tab.label}
            </NavLink>
          ))}
        </div>
        <label className="workspace-accounting-select">
          <span className="sr-only">Accounting module</span>
          <select
            aria-label="Accounting module"
            value={location.pathname}
            onChange={(event) => navigate(event.target.value)}
          >
            {tabs.map((tab) => <option key={tab.to} value={tab.to}>{tab.label}</option>)}
          </select>
        </label>
      </nav>
      {section === "journal" && <JournalListPage />}
      {section === "general-ledger" && <GeneralLedgerPage />}
      {section === "trial-balance" && <TrialBalancePage />}
    </div>
  );
}
