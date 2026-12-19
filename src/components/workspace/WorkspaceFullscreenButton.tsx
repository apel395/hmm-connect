import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";

/**
 * Toggle a table-focused fullscreen view for the current DataWorkspace.
 * The workspace fills the viewport; Escape restores the application chrome.
 */
export default function WorkspaceFullscreenButton({ className = "" }: { className?: string }) {
  const [fullscreen, setFullscreen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const workspace = buttonRef.current?.closest<HTMLElement>(".data-workspace");
    if (!workspace) return;
    workspace.classList.toggle("is-fullscreen", fullscreen);
    document.body.classList.toggle("workspace-fullscreen", fullscreen);
    // Buttons inside inactive report tabs unmount; restore chrome on exit.
    return () => {
      if (fullscreen) {
        workspace.classList.remove("is-fullscreen");
        document.body.classList.remove("workspace-fullscreen");
      }
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`workspace-tool ${className}`.trim()}
      title={fullscreen ? "Exit fullscreen table view" : "Fullscreen table view"}
      aria-label={fullscreen ? "Exit fullscreen table view" : "Fullscreen table view"}
      aria-pressed={fullscreen}
      onClick={() => setFullscreen((current) => !current)}
    >
      {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
    </button>
  );
}
