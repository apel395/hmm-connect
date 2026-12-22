import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { listBusinessUnits } from "@/modules/admin/organization/api";

export default function ReportUnitPicker({ value, onChange }: {
  value?: string | number;
  onChange: (id: string) => void;
}) {
  const units = useQuery({ queryKey: ["report-units"], queryFn: listBusinessUnits });
  const id = value == null ? "" : String(value);
  const soleUnit = units.data?.length === 1 ? units.data[0] : undefined;
  useEffect(() => {
    if (soleUnit && !id) onChange(String(soleUnit.id));
  }, [id, onChange, soleUnit]);

  if (units.isError) return <span role="alert" className="text-xs text-red-700 print:hidden">Business units could not be loaded.</span>;

  return (
    <select data-form-control className="report-header-control print:hidden" aria-label="Business unit"
      value={soleUnit && !id ? String(soleUnit.id) : id} disabled={units.isLoading}
      onChange={event => onChange(event.target.value)}>
      {units.data?.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
      {!soleUnit && <option value="">Consolidated</option>}
    </select>
  );
}
