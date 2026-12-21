import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, X } from "lucide-react";
import { Link } from "react-router-dom";
import Button from "@/components/ui/Button";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/Table";
import { getJournal } from "@/modules/finance/journals/api";
import { sourceDocumentPath } from "@/modules/finance/journals/sourceDocument";
import { apiErrorMessage } from "@/utils/apiError";
import { formatMoney } from "@/utils/formatMoney";

export type JournalSelection = { journalId: number; lineId: number | string | undefined; number: string };

export default function LedgerJournalPanel({ selection, onClose, onRestoreFocus }: {
  selection: JournalSelection;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const journalQuery = useQuery({
    queryKey: ["journal-entry", String(selection.journalId)],
    queryFn: () => getJournal(selection.journalId),
    retry: false,
  });
  const journal = journalQuery.data;
  const source = journal && sourceDocumentPath(journal.reference_type, journal.reference_id);
  const reference = journal?.reference_number || journal?.reference_type || "—";
  const status = journal && journal.status.slice(0, 1) + journal.status.slice(1).toLowerCase();

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="gl-journal-overlay print:hidden" />
      <Dialog.Content className="gl-journal-panel print:hidden" onCloseAutoFocus={event => {
        event.preventDefault();
        onRestoreFocus();
      }}>
        <header>
          <Dialog.Description>Journal detail</Dialog.Description>
          <Dialog.Title>{journal?.journal_number || selection.number || "Journal entry"}</Dialog.Title>
          <Dialog.Close asChild><button type="button" aria-label="Close journal detail" className="gl-panel-close"><X size={18} /></button></Dialog.Close>
        </header>
        <div className="gl-panel-body">
          {journalQuery.isPending && <p role="status">Loading journal…</p>}
          {journalQuery.isError && <div role="alert" className="space-y-2">
            <p>{apiErrorMessage(journalQuery.error, "Unable to load this journal.")}</p>
            <Button size="sm" variant="outline" onClick={() => journalQuery.refetch()}>Retry</Button>
          </div>}
          {journal && <>
            <dl className="gl-journal-meta">
              <div><dt>Posting date</dt><dd>{journal.journal_date}</dd></div>
              <div><dt>Status</dt><dd><span className={journal.status === "DRAFT" ? "gl-draft-status" : "gl-neutral-status"}>{status}</span></dd></div>
              <div><dt>Business unit</dt><dd>{journal.business_unit_name || "—"}</dd></div>
              <div><dt>Source document</dt><dd>{source ? <Link className="gl-source-link" to={source}>{reference}</Link> : reference}</dd></div>
              <div className="col-span-full"><dt>Description</dt><dd>{journal.description || "—"}</dd></div>
            </dl>
            <h3>Journal lines · IDR</h3>
            <Table density="compact" stickyHeader={false} className="gl-panel-lines">
              <THead><TR><TH scope="col">Account</TH><TH scope="col" numeric>Debit</TH><TH scope="col" numeric>Credit</TH></TR></THead>
              <TBody>{journal.lines.map(line => <TR key={line.id} data-journal-selected={String(line.id) === String(selection.lineId) || undefined}>
                <TD><span className="font-mono text-[11px]">{line.account_code}</span> {line.account_name}</TD>
                <TD numeric>{Number(line.debit) === 0 ? "—" : formatMoney(line.debit)}</TD>
                <TD numeric>{Number(line.credit) === 0 ? "—" : formatMoney(line.credit)}</TD>
              </TR>)}</TBody>
              <TFoot><TR><TH scope="row">Total</TH><TD numeric>{formatMoney(journal.total_debit)}</TD><TD numeric>{formatMoney(journal.total_credit)}</TD></TR></TFoot>
            </Table>
          </>}
        </div>
        <footer><Link className="gl-open-journal" to={`/journal-entries/${selection.journalId}`}>Open journal <ExternalLink size={14} aria-hidden="true" /></Link></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
