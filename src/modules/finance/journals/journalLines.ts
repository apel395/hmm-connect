import type { Journal } from "./api";
import { formatMoney, moneyNumber } from "@/utils/formatMoney";

export function orderedJournalLines(journal: Journal) {
  return [...(journal.lines ?? [])].sort((a, b) => (a.line_number ?? 0) - (b.line_number ?? 0));
}

export function journalLineAmount(value: number) {
  return moneyNumber(value) === 0 ? "—" : formatMoney(value);
}
