import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/Table";
import { journalLineAmount, orderedJournalLines } from "./journalLines";
import type { Journal } from "./api";

function lineDimension(lineName?: string | null, lineId?: number | null, journalId?: number | null, journalName?: string | null) {
  return lineName || (lineId == null ? "" : (lineId === journalId && journalName) || String(lineId));
}

interface JournalLinesTableProps {
  journals: Journal[];
  loading: boolean;
  error: boolean;
  unitNames?: ReadonlyMap<number, string>;
  onView: (journal: Journal, trigger: HTMLButtonElement) => void;
}

export default function JournalLinesTable({ journals, loading, error, unitNames, onView }: JournalLinesTableProps) {
  const rows = journals.flatMap((journal) => orderedJournalLines(journal).map((line, index) => ({ journal, line, index })));
  const message = loading ? "Loading journal lines…" : error ? "Journal lines could not be loaded. Use Refresh to try again." : "No journal lines match these filters.";

  return (
    <Table stickyHeader variant="grid" aria-label="Journal lines" className="min-w-[1120px] table-fixed" containerClassName="workspace-table-scroll border-0 shadow-none">
      <THead>
        <TR>
          <TH className="w-[172px]">Journal No.</TH>
          <TH className="w-[95px]">Date</TH>
          <TH className="w-[104px]">COA Code</TH>
          <TH className="w-[16%]">Account Name</TH>
          <TH>Line Description</TH>
          <TH className="w-[100px]">Business Unit</TH>
          <TH className="w-[13%]">Location / Dept.</TH>
          <TH className="w-[114px]" numeric>Debit</TH>
          <TH className="w-[114px]" numeric>Credit</TH>
        </TR>
      </THead>
      <TBody>
        {(loading || error || !rows.length) && (
          <TR><TD colSpan={9} className={`text-center ${error ? "text-red-700" : "text-slate-500"}`}>{message}</TD></TR>
        )}
        {!loading && !error && rows.map(({ journal, line, index }) => {
          const unit = lineDimension(unitNames?.get(line.business_unit_id ?? 0), line.business_unit_id, journal.business_unit_id, journal.business_unit_name);
          const location = lineDimension(line.location_name, line.location_id, journal.location_id, journal.location_name);
          const department = lineDimension(line.department_name, line.department_id, journal.department_id, journal.department_name);
          const dimensions = [location, department].filter(Boolean).join(" / ");
          return (
            <TR key={`${journal.id}-${line.id}`} className={index === 0 ? "border-t border-t-slate-300" : undefined}>
              <TD>
                <button type="button" className="font-semibold text-emerald-800 hover:underline focus-visible:underline" onClick={(event) => onView(journal, event.currentTarget)}>
                  {journal.journal_number}
                </button>
              </TD>
              <TD className="text-slate-600">{journal.journal_date}</TD>
              <TD className="tabular-nums">{line.account_code}</TD>
              <TD className="truncate" title={line.account_name}>{line.account_name}</TD>
              <TD className="truncate" title={line.description ?? undefined}>{line.description || "—"}</TD>
              <TD className="truncate" title={unit}>{unit || "—"}</TD>
              <TD className="truncate" title={dimensions}>{dimensions || "—"}</TD>
              <TD numeric className="tabular-nums">{journalLineAmount(line.debit)}</TD>
              <TD numeric className="tabular-nums">{journalLineAmount(line.credit)}</TD>
            </TR>
          );
        })}
      </TBody>
    </Table>
  );
}
