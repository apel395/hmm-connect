import { collectAllPages, excelDate, numberOrBlank, writeExcelWorkbook } from "@/utils/excelWorkbook";
import { listJournals } from "./api";

export async function exportJournalRegisterXlsx(filters: Record<string, unknown>) {
  const rows = await collectAllPages(async (page) => {
    const data = await listJournals({ ...filters, page, page_size: 100 });
    return { items: data.items ?? [], total_pages: Number(data.total_pages ?? 0), total_items: Number(data.total_items ?? 0) };
  });
  let debit = 0;
  let credit = 0;
  const sheetRows = rows.map((row: any) => {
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
      row.business_unit_name ?? "",
      row.location_name ?? "",
      row.department_name ?? "",
      rowDebit,
      rowCredit,
      Number(row.difference ?? rowDebit - rowCredit),
      row.created_by_name ?? "",
    ];
  });
  writeExcelWorkbook("journal-register", [{
    name: "Journal Register",
    headers: ["Journal No", "Date", "Document", "Description", "Status", "Source", "Unit", "Location", "Department", "Debit", "Credit", "Difference", "Created by"],
    rows: sheetRows,
    totals: rows.length ? [["TOTAL", ...rows.map(() => null).slice(0, 8), debit, credit, debit - credit, null]] : [],
    widths: [20, 12, 20, 42, 11, 18, 22, 22, 20, 16, 16, 16, 20],
    formats: { 1: "yyyy-mm-dd", 9: "#,##0.00", 10: "#,##0.00", 11: "#,##0.00" },
  }]);
}

export const journalRowNumbers = (row: Record<string, unknown>) => ({
  debit: numberOrBlank(row.total_debit),
  credit: numberOrBlank(row.total_credit),
});
