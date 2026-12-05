import api from "@/api/client";
import {
  collectReportPages,
  printCell,
  printMoney as money,
  printNumber as num,
  type InventoryPrintReport,
  type PrintCell,
  type PrintColumn,
  type PrintGroup,
  type ReportPage,
} from "@/utils/inventoryPrint";
import { groupInventoryRowsByAccount } from "../accountGroups";
import type { InventoryListParams } from "../api";

type Row = Record<string, any> & {
  id: number;
  inventory_account_code?: string | null;
  inventory_account_name?: string | null;
};
type Params = Record<string, unknown>;
const moneyCell = (value: unknown): PrintCell =>
  printCell(money(value), Number(value ?? 0), "#,##0.00");
const quantityCell = (value: unknown): PrintCell =>
  printCell(num(value), Number(value ?? 0), "#,##0.####");
const countCell = (value: unknown): PrintCell =>
  printCell(num(value), Number(value ?? 0), "#,##0");
const stockColumns: PrintColumn[] = [
  { label: "Item code", code: true },
  { label: "Item name" },
  { label: "Warehouse" },
  { label: "Unit" },
  { label: "Quantity", numeric: true, format: "#,##0.####" },
  { label: "Average cost", numeric: true, format: "#,##0.00" },
  { label: "Stock value", numeric: true, format: "#,##0.00" },
];
const accountName = (row: Row) =>
  row.inventory_account_code
    ? `${row.inventory_account_code} — ${row.inventory_account_name}`
    : "Unmapped inventory account";
const total = (rows: Row[], key: string) =>
  rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
const grouped = (rows: Row[], key: (row: Row) => string) => {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const name = key(row);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(row);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
};
export async function allInventoryRows(path: string, params: Params = {}) {
  return collectReportPages<Row>(
    async (page) =>
      (
        await api.get<ReportPage<Row>>(path, {
          params: { ...params, page, page_size: 100 },
        })
      ).data,
  );
}

export async function stockListReport(
  params: Params,
  context: string,
  title = "Stock List",
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory", params);
  const groups = grouped(data.items, accountName).map(([, items]) => ({
    title: items[0].inventory_account_name || "Unmapped inventory account",
    rows: items
      .sort(
        (a, b) =>
          String(a.product_code).localeCompare(String(b.product_code)) ||
          String(a.warehouse_name).localeCompare(String(b.warehouse_name)),
      )
      .map((row) => [
        row.product_code,
        row.product_name,
        row.warehouse_name,
        row.uom,
        quantityCell(row.quantity),
        moneyCell(row.average_cost),
        moneyCell(row.stock_value),
      ]),
    footer: [
      "Subtotal",
      null,
      null,
      null,
      null,
      null,
      moneyCell(total(items, "stock_value")),
    ],
  }));
  return {
    title,
    context,
    excelSheetName: title,
    excelWidths: [18, 34, 20, 8, 14, 16, 18],
    columns: stockColumns,
    groups,
    rowCount: data.items.length,
    footer: [
      "Grand total",
      null,
      null,
      null,
      null,
      null,
      moneyCell(total(data.items, "stock_value")),
    ],
  };
}

export async function inventoryPeriodValuationReport(
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory/period-report", params);
  const groups = groupInventoryRowsByAccount(data.items).map(({ label, rows }) => ({
    title: label,
    detail: `${rows.length} lines · Closing ${money(total(rows, "closing_value"))}`,
    rows: rows
      .sort((a:any,b:any)=>String(a.product_code).localeCompare(String(b.product_code))||String(a.warehouse).localeCompare(String(b.warehouse)))
      .map((row:any) => [
        row.product_code, row.product_name, row.warehouse, row.uom,
        moneyCell(row.opening_value), moneyCell(row.in_value), moneyCell(row.out_value), moneyCell(row.closing_value),
      ]),
    footer: ["Subtotal", null, null, null, moneyCell(total(rows,'opening_value')), moneyCell(total(rows,'in_value')), moneyCell(total(rows,'out_value')), moneyCell(total(rows,'closing_value'))],
  }));
  const summary:any = (data as any).summary ?? {};
  return {
    title: "Inventory Valuation / Movement",
    context,
    excelSheetName: "Inventory Valuation",
    excelWidths: [18, 34, 20, 8, 16, 16, 16, 18],
    summary: `Opening ${money(summary.opening_value)} · In ${money(summary.in_value)} · Out ${money(summary.out_value)} · Closing ${money(summary.closing_value)}`,
    rowCount: data.items.length,
    columns: [
      { label: "Item code", code: true }, { label: "Item name" }, { label: "Warehouse" }, { label: "Unit" },
      { label: "Opening value", numeric: true, format: "#,##0.00" },
      { label: "In value", numeric: true, format: "#,##0.00" },
      { label: "Out value", numeric: true, format: "#,##0.00" },
      { label: "Closing value", numeric: true, format: "#,##0.00" },
    ],
    groups,
    footer: ["Grand total", null, null, null, moneyCell(summary.opening_value), moneyCell(summary.in_value), moneyCell(summary.out_value), moneyCell(summary.closing_value)],
  };
}

export async function warehouseValuationReport(
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory", params);
  const items = grouped(data.items, (row) => String(row.warehouse_id));
  return {
    title: "Stock Valuation by Warehouse",
    context,
    excelSheetName: "Warehouse Valuation",
    excelWidths: [34, 14, 16, 18],
    rowCount: data.items.length,
    columns: [
      { label: "Warehouse" },
      { label: "Stock lines", numeric: true, format: "#,##0" },
      { label: "Low-stock lines", numeric: true, format: "#,##0" },
      { label: "Stock value", numeric: true, format: "#,##0.00" },
    ],
    groups: [
      {
        title: "Warehouses",
        rows: items.map(([, rows]) => [
          `${rows[0].warehouse_code || ""} ${rows[0].warehouse_name}`.trim(),
          countCell(rows.length),
          countCell(rows.filter((r) => r.low_stock).length),
          moneyCell(total(rows, "stock_value")),
        ]),
      },
    ],
    footer: [
      "Grand total",
      countCell(data.items.length),
      countCell(data.items.filter((r) => r.low_stock).length),
      moneyCell(total(data.items, "stock_value")),
    ],
  };
}

export async function warehouseMovementReport(
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory/period-report", params);
  const accounts = new Map<string, string>();
  for (const row of data.items) {
    const key = row.inventory_account_code || "unmapped";
    if (!accounts.has(key)) accounts.set(key, row.inventory_account_code ? `${row.inventory_account_code} — ${row.inventory_account_name || "Inventory"}` : "Unmapped inventory account");
  }
  const accountColumns = [...accounts].sort(([a], [b]) => (a === "unmapped" ? "\uffff" : a).localeCompare(b === "unmapped" ? "\uffff" : b));
  const accountTotal = (items: Row[], code: string) =>
    total(items.filter((row) => (row.inventory_account_code || "unmapped") === code), "closing_value");
  const rows = grouped(data.items, (row:any) => String(row.warehouse_id)).map(([, items]) => [
    `${items[0].warehouse_code || ""} ${items[0].warehouse}`.trim(),
    moneyCell(total(items, "opening_value")),
    moneyCell(total(items, "in_value")),
    moneyCell(total(items, "out_value")),
    moneyCell(total(items, "closing_value")),
    ...accountColumns.map(([code]) => moneyCell(accountTotal(items, code))),
  ]);
  const summary:any = (data as any).summary ?? {};
  return {
    title: "Stock Valuation by Warehouse",
    context,
    excelSheetName: "Warehouse Valuation",
    excelWidths: [34, 16, 16, 16, 18, ...accountColumns.map(() => 22)],
    summary: `Opening ${money(summary.opening_value)} · In ${money(summary.in_value)} · Out ${money(summary.out_value)} · Closing ${money(summary.closing_value)}`,
    rowCount: data.items.length,
    columns: [
      { label: "Warehouse" },
      { label: "Opening value", numeric: true, format: "#,##0.00" },
      { label: "In value", numeric: true, format: "#,##0.00" },
      { label: "Out value", numeric: true, format: "#,##0.00" },
      { label: "Closing value", numeric: true, format: "#,##0.00" },
      ...accountColumns.map(([code]) => ({ label: `Closing ${code === "unmapped" ? "unmapped" : code}`, numeric: true, format: "#,##0.00" })),
    ],
    groups: [{ title: "Warehouses", rows }],
    footer: [
      "Grand total",
      moneyCell(summary.opening_value),
      moneyCell(summary.in_value),
      moneyCell(summary.out_value),
      moneyCell(summary.closing_value),
      ...accountColumns.map(([code]) => moneyCell(accountTotal(data.items, code))),
    ],
  };
}

export async function lowStockReport(
  params: Pick<InventoryListParams, "as_of" | "business_unit_id" | "account_id">,
  context: string,
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory", {
    ...params,
    health: "LOW_STOCK",
  });
  return {
    title: "Low Stock",
    context,
    excelSheetName: "Low Stock",
    excelWidths: [18, 34, 20, 8, 14, 14, 14],
    rowCount: data.items.length,
    columns: [
      { label: "Item code", code: true },
      { label: "Item name" },
      { label: "Warehouse" },
      { label: "Unit" },
      { label: "On hand", numeric: true, format: "#,##0.####" },
      { label: "Minimum", numeric: true, format: "#,##0.####" },
      { label: "Shortage", numeric: true, format: "#,##0.####" },
    ],
    groups: grouped(data.items, accountName).map(([, items]) => ({
      title: items[0].inventory_account_name || "Unmapped inventory account",
      rows: items.map((r) => [
        r.product_code,
        r.product_name,
        r.warehouse_name,
        r.uom,
        quantityCell(r.quantity),
        quantityCell(r.minimum_stock),
        quantityCell(r.shortage),
      ]),
    })),
    footer: [
      "Grand total shortage",
      null,
      null,
      null,
      null,
      null,
      quantityCell(total(data.items, "shortage")),
    ],
  };
}

const reference = (row: Row) =>
  row.receipt_number ||
  row.purchase_order_number ||
  (row.reference_number !== "-" && row.reference_number) ||
  row.movement_number;
const direction = (row: Row) => (row.movement_type === "OUT" ? "OUT" : "IN");
const chronological = (a: Row, b: Row) =>
  String(a.movement_date).localeCompare(String(b.movement_date)) || a.id - b.id;
export async function movementReport(
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const data = await allInventoryRows("/inventory/movements", params);
  const columns: PrintColumn[] = [
    { label: "Date" },
    { label: "Source document" },
    { label: "Item code", code: true },
    { label: "Item name" },
    { label: "Warehouse" },
    { label: "Event" },
    { label: "Quantity", numeric: true, format: "#,##0.####" },
    { label: "Unit cost", numeric: true, format: "#,##0.00" },
    { label: "Value", numeric: true, format: "#,##0.00" },
    { label: "Remaining", numeric: true, format: "#,##0.####" },
  ];
  const value = (items: Row[], event: string) =>
    total(
      items.filter((r) => direction(r) === event),
      "movement_value",
    );
  return {
    title: "Stock Movement",
    context,
    excelSheetName: "Stock Movement",
    excelWidths: [14, 22, 18, 34, 20, 10, 14, 16, 18, 16],
    columns,
    rowCount: data.items.length,
    groups: grouped(data.items, accountName).map(([, items]) => ({
      title: items[0].inventory_account_name || "Unmapped inventory account",
      rows: items
        .sort(chronological)
        .map((r) => [
          r.movement_date,
          reference(r),
          r.product_code,
          r.product_name,
          r.warehouse_name,
          direction(r),
          quantityCell(r.quantity),
          moneyCell(r.unit_cost),
          printCell(
            money(r.movement_value),
            (direction(r) === "OUT" ? -1 : 1) * Number(r.movement_value),
            "#,##0.00",
          ),
          r.running_quantity == null ? "—" : quantityCell(r.running_quantity),
        ]),
      footer: [
        "Subtotal net value",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        moneyCell(value(items, "IN") - value(items, "OUT")),
        null,
      ],
    })),
    summary: `IN value: ${money(value(data.items, "IN"))} · OUT value: ${money(value(data.items, "OUT"))}`,
    footer: [
      "Grand total net value",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      moneyCell(value(data.items, "IN") - value(data.items, "OUT")),
      null,
    ],
  };
}

export async function stockCardReport(
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const dates = {
    date_from: "2026-01-01",
    date_to: new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Jakarta",
    }),
  };
  const filters = {
    ...params,
    date_from: params.date_from || dates.date_from,
    date_to: params.date_to || dates.date_to,
  };
  const [data, stockData] = await Promise.all([
    allInventoryRows("/inventory/movements", filters),
    allInventoryRows("/inventory", {
      warehouse_id: params.warehouse_id,
      account_id: params.account_id,
      as_of: filters.date_to,
    }),
  ]);
  const stock = stockData.items.filter(
    (r) => !params.product_id || r.product_id === params.product_id,
  );
  let details: any[] = [{ ...data, product_id: params.product_id }];
  if (!params.product_id && (data.items.length || stock.length)) {
    // The API calculates true running balances only when an item is selected.
    // Fetch item histories with bounded concurrency, preserving all account/date filters.
    const ids = [
      ...new Set([...data.items, ...stock].map((r) => r.product_id)),
    ];
    details = [];
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (cursor < ids.length) {
          const id = ids[cursor++];
          details.push({
            ...(await allInventoryRows("/inventory/movements", {
              ...filters,
              product_id: id,
            })),
            product_id: id,
          });
        }
      }),
    );
    const actual = details.flatMap((d) => d.items).map((r) => r.id);
    const actualIds = new Set(actual);
    if (
      actual.length !== data.items.length ||
      actualIds.size !== data.items.length ||
      data.items.some((r) => !actualIds.has(r.id))
    )
      throw new Error(
        "Stock history changed while preparing the report. Please retry.",
      );
  }
  const groups: PrintGroup[] = [];
  const seen = new Set<string>();
  for (const detail of details) {
    for (const [, items] of grouped(
      detail.items,
      (r: Row) => `${r.product_id}:${r.warehouse_id}`,
    )) {
      items.sort(chronological);
      const item = items[0];
      seen.add(`${item.product_id}:${item.warehouse_id}`);
      const balance = detail.history_balances?.find(
        (b: any) => b.warehouse_id === item.warehouse_id,
      );
      if (!balance || items.some((r) => r.running_quantity == null))
        throw new Error(
          "Stock-card balances are unavailable for an item. Please retry.",
        );
      groups.push({
        title: `${item.product_code} — ${item.product_name} · ${item.warehouse_name}`,
        detail: `Unit: ${stock.find((r) => r.product_id === item.product_id)?.uom || "—"} · Opening quantity: ${num(balance.opening_quantity)} · Closing quantity: ${num(balance.closing_quantity)}`,
        rows: items.map((r) => [
          r.movement_date,
          reference(r),
          Number(r.in_quantity) ? quantityCell(r.in_quantity) : "—",
          Number(r.out_quantity) ? quantityCell(r.out_quantity) : "—",
          quantityCell(r.running_quantity),
          moneyCell(
            r.movement_type === "OUT"
              ? -Number(r.movement_value)
              : r.movement_value,
          ),
        ]),
        footer: [
          "Period movement",
          null,
          quantityCell(total(items, "in_quantity")),
          quantityCell(total(items, "out_quantity")),
          null,
          moneyCell(
            items.reduce(
              (sum, r) =>
                sum +
                (direction(r) === "OUT" ? -1 : 1) * Number(r.movement_value),
              0,
            ),
          ),
        ],
      });
    }
  }
  for (const item of stock) {
    if (seen.has(`${item.product_id}:${item.warehouse_id}`)) continue;
    const detail = details.find((d) => d.product_id === item.product_id);
    const balance = detail?.history_balances?.find(
      (b: any) => b.warehouse_id === item.warehouse_id,
    );
    if (!balance)
      throw new Error(
        "Stock-card balances are unavailable for an item. Please retry.",
      );
    groups.push({
      title: `${item.product_code} — ${item.product_name} · ${item.warehouse_name}`,
      detail: `Unit: ${stock.find((r) => r.product_id === item.product_id)?.uom || "—"} · Opening quantity: ${num(balance.opening_quantity)} · Closing quantity: ${num(balance.closing_quantity)}`,
      rows: [],
      footer: [
        "No matching movements",
        null,
        null,
        null,
        quantityCell(balance.closing_quantity),
        null,
      ],
    });
  }
  groups.sort((a, b) => a.title.localeCompare(b.title));
  return {
    title: "Stock Card",
    context: `${context} · Period: ${filters.date_from} – ${filters.date_to}`,
    excelSheetName: "Stock Card",
    excelWidths: [14, 24, 14, 14, 20, 20],
    rowCount: data.items.length,
    columns: [
      { label: "Date" },
      { label: "Source document" },
      { label: "IN", numeric: true, format: "#,##0.####" },
      { label: "OUT", numeric: true, format: "#,##0.####" },
      { label: "Running quantity", numeric: true, format: "#,##0.####" },
      { label: "Movement value", numeric: true, format: "#,##0.00" },
    ],
    groups,
    footer: [
      "Grand total movement value",
      null,
      null,
      null,
      null,
      moneyCell(
        data.items.reduce(
          (sum, r) =>
            sum + (direction(r) === "OUT" ? -1 : 1) * Number(r.movement_value),
          0,
        ),
      ),
    ],
  };
}

export type InventoryDocumentKind = "adjustments" | "opnames" | "requests";
export async function inventoryDocumentReport(
  kind: InventoryDocumentKind,
  params: Params,
  context: string,
): Promise<InventoryPrintReport> {
  const configs = {
    adjustments: {
      path: "/stock-adjustments",
      title: "Stock Adjustments",
      sheet: "Stock Adjustments",
      totalKeys: ["total_adjustment_value"],
      columns: [
        "Number",
        "Date",
        "Warehouse",
        "Reason",
        "Status",
        "Value",
        "Created by",
      ],
      keys: [
        "adjustment_number",
        "adjustment_date",
        "warehouse_name",
        "reason",
        "status",
        "total_adjustment_value",
        "created_by_name",
      ],
    },
    opnames: {
      path: "/stock-opnames",
      title: "Stock Opname",
      sheet: "Stock Opname",
      totalKeys: ["total_items", "total_variance_quantity"],
      columns: [
        "Number",
        "Count date",
        "Warehouse",
        "Location",
        "Items",
        "Variance",
        "Status",
      ],
      keys: [
        "opname_number",
        "count_date",
        "warehouse_name",
        "location_name",
        "total_items",
        "total_variance_quantity",
        "status",
      ],
    },
    requests: {
      path: "/store-requests",
      title: "Store Requests",
      sheet: "Store Requests",
      totalKeys: ["total_remaining_quantity"],
      columns: [
        "Number",
        "Date",
        "Requester",
        "Warehouse",
        "Department",
        "Remaining",
        "Status",
      ],
      keys: [
        "sr_number",
        "request_date",
        "requester_name",
        "warehouse_name",
        "department_name",
        "total_remaining_quantity",
        "status",
      ],
    },
  };
  const config = configs[kind];
  const items = (await allInventoryRows(config.path, params)).items;
  const numericKeys = new Set([
    "total_items",
    "total_variance_quantity",
    "total_remaining_quantity",
    "total_adjustment_value",
  ]);
  const formats: Record<string, string> = {
    total_items: "#,##0",
    total_variance_quantity: "#,##0.####",
    total_remaining_quantity: "#,##0.####",
    total_adjustment_value: "#,##0.00",
  };
  const cellFor = (key: string, value: unknown): PrintCell =>
    key === "total_adjustment_value"
      ? moneyCell(value)
      : numericKeys.has(key)
        ? printCell(num(value), Number(value ?? 0), formats[key])
        : (value as PrintCell);
  return {
    title: config.title,
    context,
    excelSheetName: config.sheet,
    excelWidths: config.columns.map((_label, index) => (index === 0 ? 24 : 18)),
    rowCount: items.length,
    columns: config.columns.map((label, index) => ({
      label,
      numeric: numericKeys.has(config.keys[index]),
      format: formats[config.keys[index]],
    })),
    groups: [
      {
        title: config.title,
        rows: items.map((r) =>
          config.keys.map((key) => cellFor(key, r[key])),
        ),
      },
    ],
    footer: config.columns.map((_label, index) => {
      const key = config.keys[index];
      if (config.totalKeys.includes(key)) return cellFor(key, total(items, key));
      return index === 0 ? "Grand total" : null;
    }),
  };
}
