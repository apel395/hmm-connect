import { collectAllPages, excelDate, numberOrBlank, writeExcelWorkbook } from "@/utils/excelWorkbook";
import { listJournals, type Journal } from "./api";
import { orderedJournalLines } from "./journalLines";

export async function exportJournalRegisterXlsx(filters: Record<string, unknown>) {
  const rows = await collectAllPages<Journal>(async (page) => {
    const data = await listJournals({ ...filters, page, page_size: 100 });
    return { items: data.items ?? [], total_pages: Number(data.total_pages ?? 0), total_items: Number(data.total_items ?? 0) };
  });
  let debit = 0;
  let credit = 0;
  const sheetRows = rows.map((row) => {
    const rowDebit = Number(row.total_debit ?? 0);
    const rowCredit = Number(row.total_credit ?? 0);
    debit += rowDebit;
    credit += rowCredit;
    return [
      row.journal_number ?? "",
      excelDate(row.journal_date),
      row.reference_number ?? "",
      row.description ?? "",
      row.status ?? "",
      String(row.reference_type ?? "").replaceAll("_", " "),
      row.business_unit_name ?? row.business_unit_id ?? "",
      row.location_name ?? row.location_id ?? "",
      row.department_name ?? row.department_id ?? "",
      rowDebit,
      rowCredit,
      Number(row.difference ?? rowDebit - rowCredit),
      row.created_by_name ?? "",
    ];
  });
  const lineRows = rows.flatMap((journal) => {
    if (!Array.isArray(journal.lines)) {
      throw new Error(`Journal lines are unavailable for ${journal.journal_number}.`);
    }
    return orderedJournalLines(journal).map((line) => [
      journal.journal_number,
      excelDate(journal.journal_date),
      journal.reference_number ?? "",
      journal.description ?? "",
      journal.status,
      String(journal.reference_type ?? "").replaceAll("_", " "),
      line.line_number ?? null,
      line.account_code,
      line.account_name,
      line.description ?? "",
      Number(line.debit),
      Number(line.credit),
      line.business_unit_id === journal.business_unit_id ? journal.business_unit_name ?? line.business_unit_id : line.business_unit_id,
      line.location_name ?? line.location_id,
      line.department_name ?? line.department_id,
      line.supplier_id,
      journal.created_by_name,
      journal.posted_by_name,
    ]);
  });

  writeExcelWorkbook("journal-register", [{
    name: "Journal Register",
    headers: ["Journal No", "Date", "Document", "Description", "Status", "Source", "Unit", "Location", "Department", "Debit", "Credit", "Difference", "Created by"],
    rows: sheetRows,
    totals: rows.length ? [["TOTAL", ...Array(8).fill(null), debit, credit, debit - credit, null]] : [],
    widths: [20, 12, 20, 42, 11, 18, 22, 22, 20, 16, 16, 16, 20],
    formats: { 1: "yyyy-mm-dd", 9: "#,##0.00", 10: "#,##0.00", 11: "#,##0.00" },
  }, {
    name: "Journal Lines",
    headers: ["Journal No", "Date", "Document", "Journal Description", "Status", "Source", "Line No", "COA Code", "Account Name", "Line Description", "Debit", "Credit", "Line Unit", "Line Location", "Line Department", "Supplier ID", "Created by", "Posted by"],
    rows: lineRows,
    widths: [24, 12, 24, 38, 11, 22, 10, 15, 34, 38, 17, 17, 19, 22, 22, 12, 20, 20],
    formats: { 1: "yyyy-mm-dd", 10: "#,##0.00", 11: "#,##0.00" },
  }]);
}

export const journalRowNumbers = (row: Record<string, unknown>) => ({
  debit: numberOrBlank(row.total_debit),
  credit: numberOrBlank(row.total_credit),
});
