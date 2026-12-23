import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import api from "@/api/client";
import { ExportButton } from "@/components/common/ReportActions";
import ModuleSummary from "@/components/common/ModuleSummary";
import PageHeader from "@/components/common/PageHeader";
import ReportPicker from "@/components/reports/ReportPicker";
import Pagination from "@/components/datatable/Pagination";
import DataWorkspace, { WorkspaceFilters } from "@/components/workspace/DataWorkspace";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Empty from "@/components/ui/Empty";
import Loading from "@/components/ui/Loading";
import ReportUnitPicker from "@/components/reports/ReportUnitPicker";
import InventoryPrintButton from "@/components/print/InventoryPrintButton";
import { FORM_UI } from "@/config/formUi";
import { warehouseApi } from "@/modules/master/warehouses/api/warehouseApi";
import { warehouseErrorMessage } from "@/modules/warehouse/errors";
import { exportTablesToExcel } from "@/utils/exportPrintTables";
import useAuth from "@/store/auth";
import {
  collectReportPages,
  printCell,
  printMoney,
  printNumber,
  renderInventoryPrint,
  type InventoryPrintReport,
  type PrintCell,
} from "@/utils/inventoryPrint";
import { todayLocal } from "@/utils/dateConstraints";
import { groupInventoryRowsByAccount } from "../accountGroups";
import { inventoryApi } from "../api";
import InventoryAccountFilter from "../components/InventoryAccountFilter";

type Row = {
  id: number;
  product_id: number;
  product_code: string;
  product_name: string;
  warehouse_id: number;
  warehouse: string;
  uom: string;
  inventory_account_code?: string | null;
  inventory_account_name?: string | null;
  missing_inventory_snapshot: boolean;
} & Record<string, number | string | boolean>;
type Page = {
  items: Row[];
  total_items: number;
  total_pages: number;
  summary: Record<string, number>;
};
type Totals = Record<string, number>;
type MovementTotals = {
  totals: Totals;
  by_uom: { uom: string; totals: Totals }[];
};
type AccountSummary = MovementTotals & {
  account_id: number | null;
  account_code: string | null;
  account_name: string | null;
  stock_lines: number;
};
type ReportSummary = MovementTotals & {
  total_items: number;
  accounts: AccountSummary[];
};
type ReportFilters = {
  date_from: string;
  date_to: string;
  business_unit_id?: number;
  warehouse_id?: number;
  account_id?: number;
  search?: string;
};
type StockPage = Pick<Page, "items" | "total_items" | "total_pages">;

function displayTotals(totals: MovementTotals, measure: Measure): [string, Totals][] {
  if (measure === "value") return [["", totals.totals]];
  return totals.by_uom.map<[string, Totals]>(({ uom, totals }) => [uom, totals])
    .sort(([a], [b]) => a.localeCompare(b));
}

const input = `${FORM_UI.controlBase} ${FORM_UI.density.compact.control}`;
const columns = [
  ["opening_quantity", "Opening"],
  ["receiving_quantity", "Receiving"],
  ["operational_quantity", "Operational"],
  ["return_quantity", "Return"],
  ["replacement_quantity", "Replacement"],
  ["adjustment_quantity", "Adjustment"],
  ["other_quantity", "Other"],
  ["closing_quantity", "Closing"],
] as const;

const sum = (rows: Row[], key: string) =>
  rows.reduce((value, row) => value + Number(row[key] ?? 0), 0);

type Measure = "quantity" | "value";

function totalsByUnit(rows: Row[], measure: Measure): [string, Row[]][] {
  if (measure === "value") return [["", rows]];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const unit = row.uom?.trim() || "Unknown UOM";
    const group = groups.get(unit) ?? [];
    group.push(row);
    groups.set(unit, group);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

function measureColumns(measure: Measure) {
  return [
    ...columns.map(([key, label]) => ({
      key: measure === "value" ? key.replace("_quantity", "_value") : key,
      label: measure === "value" && key === "closing_quantity" ? "Closing value" : label,
      money: measure === "value",
    })),
    ...(measure === "quantity" ? [{ key: "closing_value", label: "Closing value", money: true }] : []),
  ];
}

/** The same measure and subtotals are used on screen, in print and in Excel. */
function buildPeriodReport(data: Page, context: string, measure: Measure): InventoryPrintReport {
  const reportColumns = measureColumns(measure);
  const cell = (value: unknown, money: boolean): PrintCell =>
    printCell(money ? printMoney(value) : printNumber(value), Number(value ?? 0), money ? "#,##0.00" : "#,##0.####");
  const groups = groupInventoryRowsByAccount(data.items).flatMap(({ label, rows }) =>
    totalsByUnit(rows, measure).map(([unit, groupRows]) => ({
      title: unit ? `${label} · ${unit}` : label,
      detail: `${groupRows.length} lines · Closing ${printMoney(sum(groupRows, "closing_value"))}`,
      rows: groupRows.map((row) => [
        row.product_code, row.product_name, row.warehouse, row.uom,
        ...reportColumns.map(({ key, money }) => cell(row[key], money)),
      ]),
      footer: [
        "Subtotal", null, null, unit || null,
        ...reportColumns.map(({ key, money }) => cell(sum(groupRows, key), money)),
      ],
    })),
  );
  return {
    title: "Stock Movement Summary",
    context: `${context} · ${measure}`,
    excelSheetName: "Stock Movement Summary",
    excelWidths: [16, 34, 20, 8, ...reportColumns.map(({ money }) => money ? 18 : 14)],
    summary: `Opening ${printMoney(data.summary?.opening_value)} · In ${printMoney(data.summary?.in_value)} · Out ${printMoney(data.summary?.out_value)} · Closing ${printMoney(data.summary?.closing_value)}`,
    columns: [
      { label: "Code", code: true },
      { label: "Description" },
      { label: "Warehouse" },
      { label: "UOM" },
      ...reportColumns.map(({ label, money }) => ({ label, numeric: true, format: money ? "#,##0.00" : "#,##0.####" })),
    ],
    groups,
    rowCount: data.items.length,
    footer: [
      "Grand total", null, null, null,
      ...reportColumns.map(({ key, money }) => money ? cell(sum(data.items, key), money) : null),
    ],
  };
}

const accountPageSize = 50;

function InventoryAccountRows({ group, measure, params }: {
  group: AccountSummary;
  measure: Measure;
  params: ReportFilters;
}) {
  const [expanded, setExpanded] = useState(false);
  const [requestedPage, setPage] = useState(1);
  const total = group.stock_lines;
  const pages = Math.ceil(total / accountPageSize);
  const page = Math.min(requestedPage, pages);
  const accountPage = useQuery({
    queryKey: ["inventory-period-report", params, "account", group.account_id, page],
    queryFn: async ({ signal }) => (await api.get<StockPage>("/inventory/period-report", {
      params: { ...params, view: "account", account_id: group.account_id ?? undefined, page, page_size: accountPageSize },
      signal,
    })).data,
    enabled: expanded,
  });
  const label = group.account_code
    ? `${group.account_code} — ${group.account_name || "Inventory"}`
    : "Unmapped inventory account";
  const reportColumns = measureColumns(measure);
  const colSpan = 3 + reportColumns.length;
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <tbody>
      <tr className="border-t bg-slate-100/80">
        <td colSpan={colSpan} className="p-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
            className="sticky left-2 flex max-w-[calc(100vw-4rem)] flex-wrap items-center gap-x-2 gap-y-1 rounded text-left hover:text-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"
          >
            <span className="flex items-center gap-1 font-semibold">
              <Chevron aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </span>
            <span className="text-[11px] text-slate-600">
              {total} lines · Closing {printMoney(group.totals.closing_value)}
            </span>
          </button>
        </td>
      </tr>
      {expanded && <>
        {pages > 1 && (
          <tr className="border-t">
            <td colSpan={colSpan} className="px-2 pb-2">
              <nav aria-label={`Stock lines for ${label}`} className="sticky left-2 w-72 max-w-[calc(100vw-4rem)]">
                <Pagination page={page} pages={pages} onChange={setPage} total={total} pageSize={accountPageSize} noun="stock lines" />
              </nav>
            </td>
          </tr>
        )}
        {accountPage.isLoading && <tr><td colSpan={colSpan} className="p-2" role="status">Loading stock lines…</td></tr>}
        {accountPage.isError && <tr><td colSpan={colSpan} className="p-2 text-red-700">
          <span role="alert">Unable to load this account’s stock lines.</span>{" "}
          <button type="button" className="underline" onClick={() => void accountPage.refetch()}>Retry</button>
        </td></tr>}
        {accountPage.data?.items.map((row) => (
          <tr key={row.id} className="border-t">
            <td className="inventory-report-item p-2" title={row.product_name}>
              <Link
                className="font-medium text-emerald-700 underline"
                to={`/inventory/movements?product_id=${row.product_id}&warehouse_id=${row.warehouse_id}&date_from=${params.date_from}&date_to=${params.date_to}`}
              >
                {row.product_code}
              </Link>
              <span className="inventory-report-item-name text-slate-500"> — {row.product_name}</span>
              {row.missing_inventory_snapshot && (
                <span className="ml-1 text-amber-700" title="Inventory snapshot missing — review">⚠</span>
              )}
            </td>
            <td>{row.warehouse}</td>
            <td>{row.uom}</td>
            {reportColumns.map(({ key, money }) => (
              <td key={key} className="p-2 text-right tabular-nums">
                {money ? printMoney(row[key]) : printNumber(row[key])}
              </td>
            ))}
          </tr>
        ))}
        {displayTotals(group, measure).map(([unit, totals]) => (
          <tr key={unit} className="border-t bg-slate-50 font-medium">
            <td colSpan={2} className="p-2 text-right text-slate-500">Subtotal</td>
            <td>{unit}</td>
            {reportColumns.map(({ key, money }) => (
              <td key={key} className="p-2 text-right tabular-nums">
                {money ? printMoney(totals[key]) : printNumber(totals[key])}
              </td>
            ))}
          </tr>
        ))}
      </>}
    </tbody>
  );
}

export default function InventoryPeriodReportPage() {
  const queryClient = useQueryClient();
  const user = useAuth((state) => state.user);
  const [unit, setUnit] = useState("");
  const [account, setAccount] = useState("");
  const accounts = useQuery({ queryKey: ["inventory-coa-filter"], queryFn: inventoryApi.accounts });
  const selectedAccount = accounts.data?.find((row) => String(row.id) === account);
  const accountLabel = selectedAccount ? `${selectedAccount.account_number} · ${selectedAccount.account_name}` : "All inventory accounts";
  const [from, setFrom] = useState(() => todayLocal().slice(0, 8) + "01");
  const [to, setTo] = useState(todayLocal);
  const [warehouse, setWarehouse] = useState("");
  const [search, setSearch] = useState("");
  const [measure, setMeasure] = useState<Measure>("quantity");
  const reportColumns = measureColumns(measure);
  const [exporting, setExporting] = useState(false);
  const warehouses = useQuery({
    queryKey: ["inventory-period-warehouses"],
    queryFn: async () => (await warehouseApi.list()).data,
  });
  const params: ReportFilters = {
    date_from: from,
    date_to: to,
    business_unit_id: Number(unit) || undefined,
    warehouse_id: Number(warehouse) || undefined,
    account_id: Number(account) || undefined,
    search: search.trim() || undefined,
  };
  const valid = !!from && !!to && from <= to;
  const fetchAll = () =>
    collectReportPages<Row, Page>(
      async (page) =>
        (
          await api.get<Page>("/inventory/period-report", {
            params: { ...params, page, page_size: 100 },
          })
        ).data,
    );
  const query = useQuery({
    queryKey: ["inventory-period-report", params, "summary"],
    queryFn: async ({ signal }) => {
      const { data } = await api.get<ReportSummary>("/inventory/period-report", {
        params: { ...params, view: "summary" },
        signal,
      });
      if (!Array.isArray(data.accounts)) throw new Error("The stock summary requires the updated inventory API.");
      return data;
    },
    enabled: valid,
  });
  const context = `${from} to ${to} · Unit ${unit || "All"} · Warehouse ${warehouse || "All"} · ${search || "All items"} · COA: ${accountLabel}`;
  const exportExcel = async () => {
    setExporting(true);
    try {
      const data = await fetchAll();
      const report = buildPeriodReport(data, context, measure);
      const documentHtml = renderInventoryPrint(
        report,
        user?.full_name || user?.username || "User",
      );
      const document = new DOMParser().parseFromString(
        documentHtml,
        "text/html",
      );
      await exportTablesToExcel(document, `Stock-${from}-${to}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };
  const summary = query.data;
  const filterKey = JSON.stringify(params);
  return (
    <DataWorkspace area="Inventory" className="data-first">
      <PageHeader
        title="Stock Movement Summary" inlineControls={<ReportUnitPicker
        value={unit}
        onChange={(value) => {
          setUnit(value);
          setWarehouse("");
        }}
      />}
        actions={
          <>
            <ReportPicker />
            <ExportButton
              scope="filtered"
              format="excel"
              label="Excel"
              disabled={!valid || query.isError || query.isLoading}
              loading={exporting}
              onClick={exportExcel}
            />
            <InventoryPrintButton
              disabled={!valid || query.isError || query.isLoading}
              reportLabel="Stock Movement Summary"
              loadReport={async () =>
                buildPeriodReport(await fetchAll(), context, measure)
              }
            />
          </>
        }
      />
      <WorkspaceFilters context={`${context} · ${measure === "value" ? "Value (IDR)" : "Quantity"}`}>
      <Card className="inventory-filter-card flex flex-wrap items-end gap-3 p-3">
        <label className="flex flex-col gap-1 text-xs">
          From
          <input
            className={input}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          To
          <input
            className={input}
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          Warehouse
          <select
            className={input}
            value={warehouse}
            onChange={(e) => setWarehouse(e.target.value)}
          >
            <option value="">All accessible warehouses</option>
            {warehouses.data?.map(
              (w: { id: number; code: string; name: string }) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ),
            )}
          </select>
        </label>
        <InventoryAccountFilter accounts={accounts} value={account} onChange={setAccount} inputClassName={`${input} max-w-64`} />
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs">
          Item
          <input
            className={input}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Code or description"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          Measure
          <select
            className={input}
            value={measure}
            onChange={(e) => setMeasure(e.target.value as Measure)}
          >
            <option value="quantity">Quantity</option>
            <option value="value">Value (IDR)</option>
          </select>
        </label>
        <Button
          variant="outline"
          onClick={() => void queryClient.invalidateQueries({ queryKey: ["inventory-period-report", params] })}
          disabled={!valid || query.isFetching}
        >
          Refresh
        </Button>
      </Card>
      </WorkspaceFilters>
      {!valid && (
        <p role="alert" className="text-sm text-red-700">
          Choose a valid date range.
        </p>
      )}
      {query.isError && (
        <p role="alert" className="text-sm text-red-700">
          Unable to load the stock report. {warehouseErrorMessage(query.error, "Retry the report.")} <button type="button" className="font-medium underline" onClick={() => void query.refetch()}>Retry</button>
        </p>
      )}
      {valid && !query.isError && summary && <>
      <ModuleSummary metrics={[
        { label: "Opening value", value: printMoney(summary.totals.opening_value) },
        { label: "Incoming", value: printMoney(summary.totals.in_value) },
        { label: "Outgoing", value: printMoney(summary.totals.out_value) },
        { label: "Closing value", value: printMoney(summary.totals.closing_value) },
      ]} />
      <Card className="workspace-data overflow-hidden">
        <div className="workspace-table-scroll overflow-x-auto">
          {summary.total_items === 0 ? (
            <Empty title="No stock movements found" description="Adjust the date range, unit, warehouse or item filter." />
          ) : (
          <table className="inventory-report-grid w-full text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th className="p-2 text-left">Item</th>
                <th>Warehouse</th>
                <th>UOM</th>
                {reportColumns.map(({ key, label }) => (
                  <th className="p-2 text-right" key={key}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            {summary.accounts.map(group => (
              <InventoryAccountRows key={`${filterKey}:${group.account_id}`} group={group} measure={measure} params={params} />
            ))}
            <tfoot>
              {displayTotals(summary, measure).map(([unit, totals]) => (
                <tr key={unit} className="border-t-2 border-slate-300 bg-slate-100 font-semibold">
                  <td colSpan={2} className="p-2 text-right">{unit ? "Total by UOM" : "Grand total"}</td>
                  <td>{unit}</td>
                  {reportColumns.map(({ key, money }) => (
                    <td key={key} className="p-2 text-right tabular-nums">
                      {money ? printMoney(totals[key]) : printNumber(totals[key])}
                    </td>
                  ))}
                </tr>
              ))}
              {measure === "quantity" && (
                <tr className="border-t bg-slate-100 font-semibold">
                  <td colSpan={reportColumns.length + 2} className="p-2 text-right">Total closing value</td>
                  <td className="p-2 text-right tabular-nums">{printMoney(summary.totals.closing_value)}</td>
                </tr>
              )}
            </tfoot>
          </table>
          )}
        </div>
        <div className="flex items-center justify-end gap-3 p-3 text-xs">
          <span>{summary.total_items} stock lines · grouped by inventory COA</span>
        </div>
      </Card>
      </>}
      {valid && query.isLoading && <Loading message="Loading stock movement summary…" />}
    </DataWorkspace>
  );
}
