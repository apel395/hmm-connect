export type TableDensity = "compact" | "standard" | "comfortable";

export const TABLE_UI = {
  defaultDensity: "compact" as TableDensity,
  density: {
    compact: {
      table: "text-[12px] leading-4",
      headerCell: "h-6 px-2 py-0.5",
      bodyCell: "px-2 py-0.5",
    },
    standard: {
      table: "text-[13px] leading-5",
      headerCell: "h-8 px-2.5 py-1",
      bodyCell: "px-2.5 py-1",
    },
    comfortable: {
      table: "text-sm",
      headerCell: "h-10 px-4 py-2.5",
      bodyCell: "px-4 py-2.5",
    },
  },
  header: "text-[11px] font-semibold tracking-[0.01em] text-slate-600",
  secondaryText: "text-[11px] text-slate-400",
  documentLink: "font-medium text-emerald-700 hover:underline",
  numeric: "text-right tabular-nums",
} as const;
