import { Link } from "react-router-dom";
import Button from "@/components/ui/Button";
import Dialog, { DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/Table";
import { formatMoney, moneyNumber } from "@/utils/formatMoney";
import type { Journal } from "./api";
import { journalLineAmount, orderedJournalLines } from "./journalLines";
import { sourceDocumentPath } from "./sourceDocument";

export default function JournalLinesPreview({ journal, onClose, onOpenJournal }: {
  journal: Journal;
  onClose: () => void;
  onOpenJournal: (id: number) => void;
}) {
  const lines = orderedJournalLines(journal);
  const sourcePath = sourceDocumentPath(journal.reference_type, journal.reference_id);
  const difference = moneyNumber(journal.difference ?? moneyNumber(journal.total_debit) - moneyNumber(journal.total_credit));
  const balanced = Math.abs(difference) < 0.005;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="!max-w-5xl !rounded-md">
        <DialogHeader><DialogTitle>Journal details</DialogTitle></DialogHeader>
        <DialogBody className="space-y-3">
          <div className="space-y-1">
            <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <strong className="text-emerald-800">{journal.journal_number}</strong>
              <span className="font-semibold text-slate-800">{journal.description}</span>
              <span className="ml-auto rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{journal.status}</span>
            </DialogDescription>
            <p className="text-xs text-slate-600">
              {[journal.journal_date, journal.reference_type?.replaceAll("_", " "), journal.business_unit_name, journal.location_name, journal.department_name].filter(Boolean).join(" · ")}
            </p>
            {sourcePath
              ? <Link to={sourcePath} state={{ returnTo: `/journal-entries/${journal.id}` }} className="text-xs font-medium text-emerald-800 underline">{journal.reference_number || "Open source document"}</Link>
              : journal.reference_number && <p className="text-xs text-slate-600">{journal.reference_number}</p>}
          </div>
          <Table variant="grid" aria-label="Full journal entry" stickyHeader density="compact" className="min-w-[660px]">
            <THead><TR><TH>Line</TH><TH>COA Code</TH><TH>Account Name</TH><TH>Line Description</TH><TH numeric>Debit</TH><TH numeric>Credit</TH></TR></THead>
            <TBody>
              {lines.map((line, index) => (
                <TR key={line.id}>
                  <TD>{line.line_number ?? index + 1}</TD><TD>{line.account_code}</TD><TD>{line.account_name}</TD><TD>{line.description || "—"}</TD>
                  <TD numeric className="whitespace-nowrap">{journalLineAmount(line.debit)}</TD><TD numeric className="whitespace-nowrap">{journalLineAmount(line.credit)}</TD>
                </TR>
              ))}
              {!lines.length && <TR><TD colSpan={6} className="text-slate-500">This journal has no lines.</TD></TR>}
            </TBody>
            <TFoot><TR className="font-semibold"><TD colSpan={4}>Total</TD><TD numeric>{formatMoney(journal.total_debit)}</TD><TD numeric>{formatMoney(journal.total_credit)}</TD></TR></TFoot>
          </Table>
        </DialogBody>
        <DialogFooter className="items-center">
          <span className={`mr-auto text-xs ${balanced ? "text-slate-600" : "font-semibold text-red-700"}`}>
            {balanced ? "Debits and credits balance" : `Debit minus credit: ${formatMoney(difference)}`}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenJournal(journal.id)}>Open original journal</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
