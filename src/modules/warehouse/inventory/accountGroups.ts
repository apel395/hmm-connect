export type InventoryAccountRow = {
  inventory_account_code?: string | null;
  inventory_account_name?: string | null;
};

export const UNMAPPED_INVENTORY_ACCOUNT = "Unmapped inventory account";

export const inventoryAccountKey = (row: InventoryAccountRow) =>
  row.inventory_account_code || "";

export const inventoryAccountLabel = (row: InventoryAccountRow) =>
  row.inventory_account_code
    ? `${row.inventory_account_code} — ${row.inventory_account_name || "Inventory"}`
    : UNMAPPED_INVENTORY_ACCOUNT;

/** Group item lines by their inventory COA, sorted by account code like the GL. */
export function groupInventoryRowsByAccount<T extends InventoryAccountRow>(
  rows: T[],
) {
  const groups = new Map<
    string,
    { key: string; label: string; rows: T[] }
  >();
  for (const row of rows) {
    const key = inventoryAccountKey(row);
    const group = groups.get(key) ?? {
      key,
      label: inventoryAccountLabel(row),
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    (a.key || "\uffff").localeCompare(b.key || "\uffff"),
  );
}
