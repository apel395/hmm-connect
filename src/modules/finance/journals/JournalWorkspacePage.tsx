import AccountingNavigation from "@/components/workspace/AccountingNavigation";
import GeneralLedgerPage from "@/modules/finance/general-ledger/GeneralLedgerPage";
import TrialBalancePage from "@/modules/finance/trial-balance/TrialBalancePage";
import JournalListPage from "./JournalListPage";

type Section = "journal" | "general-ledger" | "trial-balance";

export default function JournalWorkspacePage({ section }: { section: Section }) {
  if (section === "general-ledger") return <GeneralLedgerPage />;

  return (
    <div className="workspace-accounting-shell">
      <AccountingNavigation />
      {section === "journal" ? <JournalListPage /> : <TrialBalancePage />}
    </div>
  );
}
