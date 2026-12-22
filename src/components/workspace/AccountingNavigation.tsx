import { NavLink, useLocation, useNavigate } from "react-router-dom";

const tabs = [
  { key: "journal" as const, label: "Journal", to: "/journal", exact: true },
  { key: "general-ledger" as const, label: "General Ledger", to: "/journal/general-ledger" },
  { key: "trial-balance" as const, label: "Trial Balance", to: "/journal/trial-balance" },
];

export default function AccountingNavigation() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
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
          value={location.pathname.replace(/\/+$/, "")}
          onChange={(event) => navigate(event.target.value)}
        >
          {tabs.map((tab) => <option key={tab.to} value={tab.to}>{tab.label}</option>)}
        </select>
      </label>
    </nav>
  );
}
