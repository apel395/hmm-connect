import { useCallback, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import Sidebar from "@/components/navigation/Sidebar";
import Header from "@/components/navigation/Header";
import WorkspaceBackButton from "@/components/workspace/WorkspaceBackButton";
import { WorkspaceNavigationContext } from "@/components/workspace/workspaceNavigationContext";
import WorkspaceTabs from "@/components/workspace/WorkspaceTabs";

const INVENTORY_WORKSPACE_PATH = /^\/(?:inventory|reports\/inventory|stock-adjustments|stock-opnames|store-requests|put-away)(?:\/|$)/;

export default function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const location = useLocation();
  const [sectionNavigation, setSectionNavigation] = useState<HTMLDivElement | null>(null);

  if (location.pathname.endsWith("/print")) {
    return <><div className="p-2 print:hidden"><WorkspaceBackButton /></div><Outlet /></>;
  }

  return (
    <div data-app-print-shell className="flex h-screen overflow-hidden bg-[#F3F5F7] text-[#1F2937]">
      <Sidebar open={sidebarOpen} onClose={closeSidebar} />
      <div data-app-print-content className="flex h-screen min-w-0 flex-1 flex-col overflow-hidden">
        <Header onMenuClick={() => setSidebarOpen(true)} />
        <div className="print:hidden"><WorkspaceTabs sectionNavigationRef={setSectionNavigation} /></div>
        <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          <div data-workspace-content data-inventory-workspace={INVENTORY_WORKSPACE_PATH.test(location.pathname) || undefined} className="w-full p-1 sm:p-1.5">
            <WorkspaceNavigationContext.Provider value={sectionNavigation}><Outlet /></WorkspaceNavigationContext.Provider>
          </div>
        </main>
      </div>
    </div>
  );
}
