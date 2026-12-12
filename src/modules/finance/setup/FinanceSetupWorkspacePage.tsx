import ReportSetupPage from "./ReportSetupPage";
import ModuleWorkspaceHeader from "@/components/workspace/ModuleWorkspaceHeader";
import ChartOfAccountPage from "@/modules/master/chart-of-accounts/pages/ChartOfAccountPage";
import PostingRulesPage from "@/modules/finance/posting-rules/PostingRulesPage";
import BankAccountsSetupPage from "./BankAccountsSetupPage";
import OpeningBalancesPage from "@/modules/finance/opening-balances/OpeningBalancesPage";
import FiscalPeriodsPage from "@/modules/finance/fiscal/pages/FiscalPeriodsPage";
import CategoryAccountsPage from "./CategoryAccountsPage";

type Section = "coa" | "posting-rules" | "category-accounts" | "bank-accounts" | "opening-balances" | "accounting-periods" | "reports";

const tabs = [
  { label: "Reports", to: "/finance-setup/reports" },
  { label: "Chart of Accounts", to: "/finance-setup", exact: true },
  { label: "Direct COA", to: "/finance-setup/posting-rules" },
  { label: "Item Categories", to: "/finance-setup/category-accounts" },
  { label: "Bank Accounts", to: "/finance-setup/bank-accounts" },
  { label: "Opening Balances", to: "/finance-setup/opening-balances" },
  { label: "Accounting Periods", to: "/finance-setup/accounting-periods" },
];

export default function FinanceSetupWorkspacePage({ section }: { section: Section }) {
  return (
    <div className="space-y-5">
      <ModuleWorkspaceHeader
        title="Finance Setup"
        description="Configure chart of accounts, direct master mappings, bank accounts, opening balances, and accounting periods."
        tabs={tabs}
      />
      {section === "reports" && <ReportSetupPage />}
      {section === "coa" && <ChartOfAccountPage />}
      {section === "posting-rules" && <PostingRulesPage />}
      {section === "category-accounts" && <CategoryAccountsPage />}
      {section === "bank-accounts" && <BankAccountsSetupPage />}
      {section === "opening-balances" && <OpeningBalancesPage />}
      {section === "accounting-periods" && <FiscalPeriodsPage />}
    </div>
  );
}
