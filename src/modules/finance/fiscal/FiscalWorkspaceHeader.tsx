import WorkspaceSectionNavigation from "@/components/workspace/WorkspaceSectionNavigation";

const tabs = [
  { label: "COA & Mapping", to: "/finance/fiscal/coa", exact: true },
  { label: "Reconciliation", to: "/finance/fiscal/reconciliation" },
  { label: "Lampiran 1D", to: "/finance/fiscal/lampiran-1d" },
  { label: "SPT Tahunan 1771", to: "/finance/fiscal/spt-1771" },
];

export default function FiscalWorkspaceHeader() {
  return <WorkspaceSectionNavigation title="Fiscal" tabs={tabs} />;
}
