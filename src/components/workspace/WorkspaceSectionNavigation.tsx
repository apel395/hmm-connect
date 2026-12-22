import { useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { WorkspaceNavigationContext } from "./workspaceNavigationContext";

export interface WorkspaceTab {
  label: string;
  to: string;
  exact?: boolean;
  aliases?: string[];
}

export default function WorkspaceSectionNavigation({ title, tabs }: {
  title: string;
  tabs: WorkspaceTab[];
}) {
  const host = useContext(WorkspaceNavigationContext);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const links = useRef<HTMLDivElement>(null);
  const path = pathname.replace(/\/+$/, "");
  const active = tabs.find(tab => [tab.to, ...(tab.aliases ?? [])].some(to =>
    path === to || (!tab.exact && path.startsWith(`${to}/`)),
  ));

  useEffect(() => {
    const nav = links.current;
    const current = nav?.querySelector('[aria-current="page"]');
    if (!nav || !current) return;
    const viewport = nav.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    if (item.left < viewport.left) nav.scrollLeft += item.left - viewport.left;
    else if (item.right > viewport.right) nav.scrollLeft += item.right - viewport.right;
  }, [host, active]);

  const navigation = (
    <nav className="workspace-section-nav print:hidden" aria-label={`${title} workspace`}>
      <div className="workspace-section-links" ref={links}>
        {tabs.map(tab => (
          <Link key={tab.to} to={tab.to} aria-current={tab === active ? "page" : undefined}>{tab.label}</Link>
        ))}
      </div>
      <select className="workspace-section-select" data-form-control aria-label={`${title} section`}
        value={active?.to ?? ""} onChange={event => navigate(event.target.value)}>
        {!active && <option value="" disabled>{title}</option>}
        {tabs.map(tab => <option key={tab.to} value={tab.to}>{tab.label}</option>)}
      </select>
    </nav>
  );

  if (host === undefined) return navigation;
  return host ? createPortal(navigation, host) : null;
}
