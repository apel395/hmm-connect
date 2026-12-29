import WorkspaceSectionNavigation from "@/components/workspace/WorkspaceSectionNavigation";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import CashBankPage from "./CashBankPage";
import { cashBankTabs } from "./cashBankTabs";
import BankTransferListPage from "./BankTransferListPage";
import BankReconciliationListPage from "@/modules/finance/bank-reconciliation/BankReconciliationListPage";
import CashFlowStatementPage from "./CashFlowStatementPage";

type Section = "overview" | "transfers" | "reconciliation" | "cash-flow";


export default function CashBankWorkspacePage({ section }: { section: Section }) {
  return (
    <DataWorkspace area="Finance"><>
      <WorkspaceSectionNavigation title="Cash & Bank" tabs={cashBankTabs} />
      {section === "overview" && <CashBankPage />}
      {section === "transfers" && <BankTransferListPage />}
      {section === "reconciliation" && <BankReconciliationListPage />}
      {section === "cash-flow" && <CashFlowStatementPage />}
    </></DataWorkspace>
  );
}
