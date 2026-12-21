import { formatMoney } from "@/utils/formatMoney";
import type { Amounts } from "./FinancialReportPage";

export type ProfitLossMetric = Exclude<keyof Amounts, "movement"> | "last_year_change" | "last_month_change";

export const profitLossComparisons = {
  all: ["current", "budget", "last_month", "last_year", "variance"],
  lastYear: ["current", "last_year", "last_year_change"],
  lastMonth: ["current", "last_month", "last_month_change"],
  budget: ["current", "budget", "variance"],
} as const satisfies Record<string, readonly ProfitLossMetric[]>;

export const profitLossMetricNames: Record<ProfitLossMetric, string> = {
  current: "Actual",
  budget: "Budget",
  last_month: "Prior Month",
  last_year: "Prior Year",
  variance: "Budget Variance",
  last_year_change: "Year-over-Year Change",
  last_month_change: "Month-over-Month Change",
};

export function worksheetAmount(amounts: Amounts, metric: ProfitLossMetric) {
  if (metric !== "last_year_change" && metric !== "last_month_change") return amounts[metric];
  const previous = amounts[metric === "last_year_change" ? "last_year" : "last_month"];
  return amounts.current == null || previous == null ? null : Number(amounts.current) - Number(previous);
}

const labels: Record<string, string> = {
  REVENUE: "Revenue",
  COST_OF_REVENUE: "Cost of Goods Sold",
  OPERATING_PAYROLL: "Operating Payroll",
  OPERATING_EXPENSE: "Operating Expenses",
  OVERHEAD_PAYROLL: "Overhead Payroll",
  OVERHEAD_EXPENSE: "Overhead Expenses",
  NONOPERATING_INCOME: "Non-operating Income",
  UNDER_EXPENSE: "Non-operating Expenses",
  UNCLASSIFIED: "Unclassified Expenses",
  GOI: "Gross Operating Income",
  GOP: "Gross Operating Profit / (Loss)",
  TOTAL_DEDUCTIONS: "Net Non-operating Expenses",
  NOP: "Net Operating Profit / (Loss)",
};

export function profitLossLabel(
  key: string, label: string, kind: "category" | "detail" | "subtotal", categories: ReadonlyMap<string, string>,
) {
  if (kind !== "detail") return labels[key] ?? label;
  const category = key.slice(0, key.indexOf(":"));
  // This synthetic detail can repeat a category caption. Real COA names stay intact.
  return categories.get(category) === label ? labels[category] ?? label : label;
}

export function worksheetMoney(value: string | number | null | undefined) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const amount = Number(value);
  const formatted = formatMoney(Math.abs(amount));
  if (formatted === formatMoney(0)) return "—";
  return amount < 0 ? `(${formatted})` : formatted;
}
