import WorkspaceSectionNavigation from "@/components/workspace/WorkspaceSectionNavigation";

const tabs = [
  { label: "Receivables Summary", to: "/accounts-receivable", exact: true },
  { label: "Receivables Detail", to: "/accounts-receivable/detail" },
  { label: "AR Aging", to: "/accounts-receivable/aging" },
];

export default function ARWorkspaceHeader() {
  return <WorkspaceSectionNavigation title="Accounts Receivable" tabs={tabs} />;
}
