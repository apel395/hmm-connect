export type ReceivingDestination = "WAREHOUSE" | "DIRECT_USE";
export interface LineRouting {
  inventory_treatment?: string;
  destination_type?: ReceivingDestination | null;
  destination_override_reason?: string | null;
  original_destination?: ReceivingDestination;
}
export function masterDestination(treatment?: string): ReceivingDestination | undefined {
  if (treatment === "STOCK") return "WAREHOUSE";
  if (["DIRECT_USE", "NON_STOCK", "FIXED_ASSET"].includes(treatment ?? "")) return "DIRECT_USE";
  return undefined;
}
export function isPerReceipt(treatment?: string): boolean {
  return treatment === "PER_RECEIPT";
}
export function needsDestinationChoice(treatment?: string): boolean {
  return masterDestination(treatment) === undefined;
}
export function destinationFor(line: LineRouting): ReceivingDestination | undefined {
  return line.destination_type ?? masterDestination(line.inventory_treatment);
}
export function destinationLabel(destination?: string, treatment?: string): string {
  if (treatment === "FIXED_ASSET" && destination === "DIRECT_USE") return "Fixed Asset";
  if (destination === "WAREHOUSE" || destination === "INVENTORY") return "Warehouse";
  if (destination === "DIRECT_USE") return "Direct Use";
  if (destination === "MIXED") return "Mixed";
  if (isPerReceipt(treatment)) return "Choose per receipt";
  if (needsDestinationChoice(treatment)) return "Choose destination";
  return "Item Master";
}
export function destinationError(line: LineRouting): string | undefined {
  const current = destinationFor(line), baseline = masterDestination(line.inventory_treatment), original = line.original_destination;
  if (!current) return isPerReceipt(line.inventory_treatment)
    ? "Choose Warehouse or Direct Use for this per-receipt item."
    : "Choose Warehouse or Direct Use for this item.";
  // A per-receipt item has no default to deviate from, so no reason is required.
  if (baseline && current !== baseline && current !== original && (line.destination_override_reason ?? "").trim().length < 3) {
    return "Enter a reason (at least 3 characters) for this destination exception.";
  }
}
