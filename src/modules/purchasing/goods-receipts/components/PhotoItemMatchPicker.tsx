import ProductCombobox, { type ProductComboboxOption } from "@/components/form/ProductCombobox";
import type { PurchaseCatalog } from "@/modules/master/products/components/InvoiceProductForm";
import type { PhotoItemMatch } from "../hooks/useReceivingPhotoImport";

export default function PhotoItemMatchPicker({
  catalog, match, product, label, canCreate, onClear, onSelect, onCreate,
}: {
  catalog: PurchaseCatalog | "";
  match?: PhotoItemMatch;
  product?: ProductComboboxOption | null;
  label?: string;
  canCreate: boolean;
  onClear: () => void;
  onSelect: (product: ProductComboboxOption) => void;
  onCreate: () => void;
}) {
  return <div className="space-y-1">
    <ProductCombobox remote disabled={!catalog} catalogType={catalog || undefined} value={product?.id}
      products={product ? [product] : []}
      placeholder={catalog ? label || "Search BUY items" : "Choose a BUY catalog"}
      onChange={id => { if (!id) onClear(); }} onSelect={onSelect} />
    {!product && match?.status === "REVIEW" && <div className="text-amber-800">
      <p>Confirm the item and purchase unit.</p>
      {match.candidates.map(candidate => <div key={candidate.id}>
        {candidate.is_active ? <button type="button" className="break-words text-left text-blue-700 underline"
          onClick={() => onSelect(candidate)}>{candidate.code} · {candidate.name} ({candidate.uom})</button>
          : <span>{candidate.code} · {candidate.name} (inactive)</span>}
      </div>)}
    </div>}
    {!product && match?.status === "MISSING" && <div>
      <span className="text-slate-600">No exact catalog match</span>
      {canCreate && <button type="button" className="ml-2 text-blue-700 underline" onClick={onCreate}>Create Item Master</button>}
    </div>}
  </div>;
}
