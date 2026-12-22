import { useCallback, useEffect, useRef } from "react";
import { useBeforeUnload, useBlocker, useNavigate, useSearchParams } from "react-router-dom";
import PageHeader from "@/components/common/PageHeader";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import Button from "@/components/ui/Button";
import useAuthorization from "@/hooks/useAuthorization";
import { ReceivingPhotoImportWorkspace } from "../components/ReceivingPhotoImportDialog";
import { useReceivingPhotoAvailability } from "../hooks/useReceivingPhotoImport";

export default function ReceivingPhotoImportPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isSuperuser, hasPermission } = useAuthorization();
  const canImport = isSuperuser() || (hasPermission("receiving.create") && hasPermission("receiving.post"));
  const availability = useReceivingPhotoAvailability(canImport);
  const unsaved = useRef(false);
  const setUnsaved = useCallback((dirty: boolean) => { unsaved.current = dirty; }, []);
  const back = () => navigate("/receiving");
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved.current && (
    currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search
  ));

  useBeforeUnload(useCallback(event => {
    if (!unsaved.current) return;
    event.preventDefault();
    event.returnValue = "";
  }, []));

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Leave without saving your photo review edits?")) {
      unsaved.current = false;
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker]);

  if (!canImport || availability.data !== true) return (
    <DataWorkspace area="Purchasing"><section className="space-y-4">
      <PageHeader title="Upload Historical Receiving Photos" actions={
        <Button type="button" variant="outline" onClick={back}>Back to Receiving</Button>
      } />
      <p role="status">{availability.isLoading ? "Checking photo import availability…" : "Receiving photo import is unavailable."}</p>
    </section></DataWorkspace>
  );

  return <DataWorkspace area="Purchasing"><ReceivingPhotoImportWorkspace onClose={() => {
    unsaved.current = false;
    back();
  }} page={{
    jobId: searchParams.get("job") || undefined,
    onJobChange: id => setSearchParams(id ? { job: id } : {}),
    onDirtyChange: setUnsaved,
    onBack: back,
  }} /></DataWorkspace>;
}
