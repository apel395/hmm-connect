import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { destinationFor, destinationLabel, isPerReceipt, masterDestination, needsDestinationChoice, type LineRouting, type ReceivingDestination } from "../destination";
import { PURCHASING_LINE_INPUT } from "../../components/purchasingFields";
import type { PreviewResolution, ReceivingAccountPreview } from "../useReceivingAccountPreview";

type Props = {
  name: string;
  line: LineRouting;
  onChange: (value: Partial<LineRouting>) => void;
  preview?: ReceivingAccountPreview;
};

const SOURCE_LABEL: Record<string, string> = {
  item: "Item Master",
  category: "Category",
  expense_pair: "Expense account",
  location: "Location default",
  global: "Global default",
};

function resolutionFor(line: LineRouting, effective?: string, preview?: ReceivingAccountPreview): PreviewResolution | undefined {
  if (!preview) return undefined;
  if (line.inventory_treatment === "FIXED_ASSET") return preview.fixed_asset;
  if (effective === "WAREHOUSE" || effective === "INVENTORY") return preview.warehouse;
  if (effective === "DIRECT_USE") return preview.direct_use;
  return undefined;
}

export default function ReceivingDestinationField({ name, line, onChange, preview }: Props) {
  const perReceipt = isPerReceipt(line.inventory_treatment);
  const choose = needsDestinationChoice(line.inventory_treatment);
  const [expanded, setExpanded] = useState(perReceipt || choose);
  const baseline = masterDestination(line.inventory_treatment);
  const effective = destinationFor(line);
  const exceptional = Boolean(baseline) && effective !== baseline;
  const needsReason = exceptional;
  const canOverride = line.inventory_treatment === "STOCK" || line.inventory_treatment === "DIRECT_USE" || line.inventory_treatment === "PER_RECEIPT" || choose;
  const resolution = resolutionFor(line, effective, preview);
  const account = resolution?.account;
  const reason = resolution?.source ? SOURCE_LABEL[resolution.source] : null;
  return <div className="min-w-0 space-y-1">
    <div className="flex items-center justify-between gap-2">
      <span title={exceptional ? "Receiving exception" : choose ? "Choose destination" : "From Item Master"} className={`whitespace-nowrap text-xs ${exceptional ? "font-medium text-amber-800" : choose && !effective ? "font-medium text-blue-800" : "text-slate-700"}`}>{destinationLabel(effective, line.inventory_treatment)}{needsReason ? " *" : ""}</span>
      {canOverride && <button type="button" className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-emerald-700" aria-label={`Destination options for ${name}`} title={perReceipt ? "Choose destination" : choose ? "Choose destination" : "Special case"} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}><SlidersHorizontal size={14}/></button>}
    </div>
    {account
      ? <span className={`block max-w-56 truncate text-[11px] ${exceptionLine(resolution) ? "font-medium text-amber-700" : "text-slate-500"}`} title={reason ? `Account from ${reason}` : undefined}>
          {account.account_name} · {account.account_code}{reason ? ` · ${reason}` : ""}
        </span>
      : resolution?.error
        ? <span className="block max-w-56 truncate text-[11px] font-medium text-amber-700" title={resolution.error}>No posting account — check item setup</span>
        : null}
    {expanded && canOverride && <div className="space-y-1">
      <select aria-label={`Destination for ${name}`} className={PURCHASING_LINE_INPUT} value={line.destination_type ?? ""} onChange={event => onChange({ destination_type: (event.target.value || null) as ReceivingDestination | null, destination_override_reason: null })}>
        <option value="">{baseline ? `Item Master (${destinationLabel(baseline)})` : "Choose destination"}</option>
        <option value="WAREHOUSE">Warehouse</option>
        <option value="DIRECT_USE">Direct Use</option>
      </select>
      {needsReason && <input aria-label={`Destination reason for ${name}`} className={PURCHASING_LINE_INPUT} maxLength={500} placeholder="Reason (at least 3 characters)" value={line.destination_override_reason ?? ""} onChange={event => onChange({destination_override_reason: event.target.value})}/>}
    </div>}
    {!expanded && line.destination_override_reason && <span className="block max-w-56 truncate text-[11px] text-slate-500" title={line.destination_override_reason}>{line.destination_override_reason}</span>}
  </div>;
}

function exceptionLine(resolution?: PreviewResolution): boolean {
  return Boolean(resolution?.error) || resolution?.source === "location" || resolution?.source === "global";
}
