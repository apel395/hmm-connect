import * as XLSX from "xlsx";

export type ExcelValue = string | number | boolean | Date | null | undefined;

export interface ExcelSheet {
  name: string;
  headers: string[];
  rows: ExcelValue[][];
  totals?: ExcelValue[][];
  widths?: number[];
  /** Column index -> Excel number/date format code. */
  formats?: Record<number, string>;
  freezeHeader?: boolean;
  autofilter?: boolean;
}

export interface ExcelPage<T> {
  items: T[];
  total_pages: number;
  total_items?: number;
}

/** Collect every server-paginated row for an export. Refuses changing totals. */
export async function collectAllPages<T>(
  fetchPage: (page: number) => Promise<ExcelPage<T>>,
): Promise<T[]> {
  const first = await fetchPage(1);
  if (!Array.isArray(first.items) || !Number.isInteger(first.total_pages) || first.total_pages < 0) {
    throw new Error("Invalid report response");
  }
  const items = [...first.items];
  for (let page = 2; page <= first.total_pages; page += 1) {
    const next = await fetchPage(page);
    if (!Array.isArray(next.items)) throw new Error("Invalid report response");
    if (
      typeof first.total_items === "number" &&
      typeof next.total_items === "number" &&
      next.total_items !== first.total_items
    ) {
      throw new Error("Data changed while preparing the export. Please retry.");
    }
    items.push(...next.items);
  }
  return items;
}

const uniqueSheetName = (name: string, used: Set<string>) => {
  const base = (name.replace(/[\\/?*[\]:]/g, " ").trim() || "Sheet").slice(0, 31);
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    const suffix = ` (${index++})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(candidate);
  return candidate;
};

/**
 * Build a multi-sheet workbook with real numeric/date cells, frozen header,
 * autofilter and readable column widths. Values are appended exactly as passed;
 * callers decide whether a cell is a number, a date or text.
 */
export function writeExcelWorkbook(fileName: string, sheets: ExcelSheet[]) {
  if (!sheets.length) throw new Error("No data is available to export");
  const workbook = XLSX.utils.book_new();
  const used = new Set<string>();
  for (const spec of sheets) {
    const matrix: ExcelValue[][] = [
      spec.headers,
      ...spec.rows,
      ...(spec.totals ?? []),
    ];
    const sheet = XLSX.utils.aoa_to_sheet(matrix, { cellDates: true });
    for (let rowIndex = 1; rowIndex < matrix.length; rowIndex += 1) {
      for (let columnIndex = 0; columnIndex < spec.headers.length; columnIndex += 1) {
        const value = matrix[rowIndex]?.[columnIndex];
        const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (!cell) continue;
        if (value instanceof Date) {
          cell.t = "d";
          cell.z = spec.formats?.[columnIndex] ?? "yyyy-mm-dd";
        } else if (typeof value === "number" && Number.isFinite(value)) {
          cell.t = "n";
          const format = spec.formats?.[columnIndex];
          if (format) cell.z = format;
        }
      }
    }
    const columnCount = Math.max(1, spec.headers.length);
    const lastColumn = XLSX.utils.encode_col(columnCount - 1);
    sheet["!cols"] = (spec.widths ?? spec.headers.map((header) => Math.min(48, Math.max(12, header.length + 4))))
      .map((width) => ({ wch: width }));
    if (spec.freezeHeader !== false) sheet["!views"] = [{ state: "frozen", ySplit: 1 }];
    if (spec.autofilter !== false) sheet["!autofilter"] = { ref: `A1:${lastColumn}${Math.max(1, matrix.length)}` };
    XLSX.utils.book_append_sheet(workbook, sheet, uniqueSheetName(spec.name, used));
  }
  XLSX.writeFile(workbook, `${fileName}.xlsx`);
}

/** Convert an ISO date (yyyy-mm-dd) to a real date cell without timezone drift. */
export function excelDate(value?: string | null): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function numberOrBlank(value: unknown): number | null {
  if (value == null || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}
