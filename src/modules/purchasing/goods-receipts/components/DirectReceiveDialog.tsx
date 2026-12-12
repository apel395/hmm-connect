import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import "../receiving-lines.css";
import api from "@/api/client";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Button from "@/components/ui/Button";
import Dialog, {
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import CurrencyInput from "@/components/form/CurrencyInput";
import QuantityInput from "@/components/form/QuantityInput";
import ProductCombobox, {
  type ProductComboboxOption,
} from "@/components/form/ProductCombobox";
import SearchableSelect from "@/components/form/SearchableSelect";
import {
  filterBusinessUnits,
  listDepartments,
  listLocations,
} from "@/modules/admin/organization/api";
import { useWarehouses } from "@/modules/master/warehouses/hooks/useWarehouses";
import { useSuppliers } from "@/modules/master/suppliers/hooks/useSuppliers";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { productApi } from "@/modules/master/products/api/productApi";
import useAuthorization from "@/hooks/useAuthorization";
import { isBeforeToday, nowLocal } from "@/utils/dateConstraints";
import { useReceiveGoods } from "../hooks/useGoodsReceipts";
import ReceivingDestinationField from "./ReceivingDestinationField";
import ReceivingBillingFields from "./ReceivingBillingFields";
import { useReceivingAccountPreview } from "../useReceivingAccountPreview";
import { emptyReceivingBilling, receivingBillingPayload, validateReceivingBilling } from "../billing";
import { destinationFor, destinationError, type LineRouting } from "../destination";
import { mapPurchasingFieldPaths, readPurchasingError, usePurchasingFieldErrors } from "../../fieldErrors";
import { PURCHASING_FIELD, PURCHASING_SMALL_INPUT, PURCHASING_TEXTAREA } from "../../components/purchasingFields";

type Line = LineRouting & { market_list_item_id?: number; product_id: number; quantity: number; unit_cost: number; tax_rate?:number; expense_account_id?: number | null };
const money = (value: unknown) =>
  Number(value ?? 0).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const option = (row: any) => ({
  id: Number(row.id),
  label: row.code ? `${row.code} - ${row.name}` : row.name,
  keywords: [row.code ?? "", row.name ?? ""],
});
const suggestedPrice = (product?: ProductComboboxOption) =>
  Number(product?.suggested_unit_cost ?? product?.location_last_purchase_price ?? product?.reference_cost ?? product?.last_purchase_price ?? 0);
const priceSourceLabel = (product?: ProductComboboxOption): string | undefined => {
  const price = Number(product?.suggested_unit_cost ?? product?.location_last_purchase_price ?? 0);
  if (!price) return undefined;
  if (product?.suggested_price_source === "LOCATION_RECEIPT") return "Last at this location";
  if (product?.suggested_price_source === "RECEIPT_HISTORY") return "Last receipt";
  if (product?.suggested_price_source === "ITEM_MASTER") return "Item Master cost";
  return undefined;
};
export default function DirectReceiveDialog({
  open,
  onClose,
  marketListMode = false,
}: {
  open: boolean;
  onClose: () => void;
  marketListMode?: boolean;
}) {
  const supplierQuery = useSuppliers("", 100, open);
  const suppliers = supplierQuery.data ?? [];
  const { data: warehouses = [] } = useWarehouses();
  const receive = useReceiveGoods();
  const { hasPermission } = useAuthorization();
  const [marketListId, setMarketListId] = useState<number>();
  const marketLists = useQuery({queryKey:["receivable-market-lists"],queryFn:async()=>(await api.get("/goods-receipts/receivable-market-lists")).data,enabled:open && marketListMode,refetchOnWindowFocus:false});
  const [catalogType, setCatalogType] = useState<"CATERING" | "HOTEL" | "ALL">("ALL");
  const [supplierId, setSupplierId] = useState<number>();
  const [businessUnitId, setBusinessUnitId] = useState<number>();
  const [departmentId, setDepartmentId] = useState<number>();
  const [locationId, setLocationId] = useState<number>();
  const [warehouseId, setWarehouseId] = useState<number>();
  const [receivedAt, setReceivedAt] = useState(nowLocal());
  const [historical, setHistorical] = useState(false);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [billing, setBilling] = useState(emptyReceivingBilling);
  const fieldErrors = usePurchasingFieldErrors(open);
  const [lines, setLines] = useState<Line[]>([
    { product_id: 0, quantity: 1, unit_cost: 0 },
  ]);
  const [productRows, setProductRows] = useState<ProductComboboxOption[]>([]);
  const accountPreviews = useReceivingAccountPreview(lines.map(line => line.product_id), locationId, open);
  const routingFor = (line: Line) => ({...line, inventory_treatment: productRows.find(product => product.id === line.product_id)?.inventory_treatment});
  const hasWarehouse = lines.some(line => line.product_id && line.quantity > 0 && destinationFor(routingFor(line)) === "WAREHOUSE");
  const hasDirectUse = lines.some(line => line.product_id && destinationFor(routingFor(line)) === "DIRECT_USE");
  const expenseAccounts = useQuery({queryKey:["receiving-expense-accounts"],queryFn:()=>getAllAccountLookup({account_type:"EXPENSE",is_active:true,is_posting:true}),enabled:open && hasDirectUse});
  const businessUnits = useQuery({
    queryKey: ["business-units", "direct-receipt"],
    queryFn: () => filterBusinessUnits({ is_active: true }),
    enabled: open,
  });
  const departments = useQuery({
    queryKey: ["departments", "direct-receipt", businessUnitId, locationId],
    queryFn: () =>
      listDepartments({ business_unit_id: businessUnitId, location_id: locationId, is_active: true }),
    enabled: open && !!locationId,
  });
  const locations = useQuery({
    queryKey: ["locations", "direct-receipt", businessUnitId],
    queryFn: () =>
      listLocations({ business_unit_id: businessUnitId, is_active: true, assigned_only: true }),
    enabled: open && !!businessUnitId,
  });
  useEffect(() => {
    if (!marketListMode || !marketListId) return;
    const source = (marketLists.data ?? []).find((row: any) => row.id === marketListId);
    if (!source) return;
    setBusinessUnitId(source.business_unit_id);
    setLocationId(source.location_id);
    setDepartmentId(source.department_id);
    setLines(source.items.map((item: any) => ({market_list_item_id:item.market_list_item_id,product_id:item.product_id,quantity:Number(item.remaining_quantity),unit_cost:Number(item.unit_cost),expense_account_id:item.purchase_account_id,tax_rate:item.is_taxable?Number(item.tax_rate??0):0,destination_type:null})));
    setProductRows(source.items.map((item: any) => ({id:item.product_id,code:item.product_code,name:item.product_name,uom:item.uom,catalog_type:item.catalog_type,inventory_treatment:item.inventory_treatment,purchase_account_id:item.purchase_account_id,is_taxable:item.is_taxable,tax_rate:item.tax_rate})));
    setWarehouseId(undefined);
  }, [marketListMode, marketListId, marketLists.data]);
  const rememberProduct = (product: ProductComboboxOption) =>
    setProductRows((current) =>
      current.some((row) => row.id === product.id)
        ? current
        : [...current, product],
    );
  const subtotal = useMemo(
    () =>
      lines.reduce(
        (sum, line) =>
          sum + Number(line.quantity || 0) * Number(line.unit_cost || 0),
        0,
      ),
    [lines],
  );
  const tax = useMemo(()=>lines.reduce((sum,line)=>sum+line.quantity*line.unit_cost*Number(line.tax_rate||0)/100,0),[lines]);
  const patch = (index: number, value: Partial<Line>) =>
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...value } : line)),
    );
  const [applyingLastPrices, setApplyingLastPrices] = useState(false);
  const applyLocationPrices = async () => {
    const ids = [...new Set(lines.filter((line) => line.product_id > 0).map((line) => line.product_id))];
    if (!ids.length || !locationId) return;
    setApplyingLastPrices(true);
    try {
      const response = await productApi.priceSuggestions(ids, locationId, businessUnitId);
      const suggestions = new Map(response.data.items.map((item) => [item.product_id, item]));
      setLines((current) => current.map((line) => {
        const suggestion = suggestions.get(line.product_id);
        const price = Number(suggestion?.suggested_unit_cost ?? 0);
        // Never overwrite a price the user already entered.
        return price > 0 && Number(line.unit_cost) <= 0 ? { ...line, unit_cost: price } : line;
      }));
    } catch {
      toast.error("Could not load price history for this location.");
    } finally {
      setApplyingLastPrices(false);
    }
  };
  const submit = async () => {
    const fail = (field: string, message: string) => { fieldErrors.setLocal(field, message); return undefined; };
    if (marketListMode && !marketListId) return fail("market_list_id", "Choose an approved Market List");
    if (!supplierId) return fail("supplier_id", "Supplier is required.");
    if (!businessUnitId) return fail("business_unit_id", "Business Unit is required.");
    if (!departmentId) return fail("department_id", "Department is required.");
    if (!locationId) return fail("location_id", "Location is required.");
    if (hasWarehouse && !warehouseId) return fail("warehouse_id", "Warehouse is required.");
    if (!receivedAt) return fail("received_at", "Receipt Date/Time is required.");
    if (historical && !isBeforeToday(receivedAt)) return fail("received_at", "Historical entry requires a past business date.");
    const billingIssue = validateReceivingBilling(billing, subtotal);
    if (billingIssue) return fail("billing", billingIssue);
    const routingIndex = lines.findIndex(line => line.product_id && line.quantity > 0 && Boolean(destinationError(routingFor(line))));
    if (routingIndex >= 0) return fail(`items[${routingIndex}].destination_type`, destinationError(routingFor(lines[routingIndex])) || "Choose a destination for every received item.");
    const validIndexes = lines
      .map((line, index) => line.product_id && line.quantity > 0 ? index : -1)
      .filter((index) => index >= 0);
    const items = validIndexes.map((index) => {
      const line = lines[index];
      return {
        market_list_item_id: line.market_list_item_id,
        product_id: line.product_id,
        destination_type: line.destination_type ?? null,
        destination_override_reason: line.destination_override_reason || null,
        expense_account_id: destinationFor(routingFor(line)) === "DIRECT_USE" ? line.expense_account_id ?? null : null,
        quantity: line.quantity,
        unit_cost: line.unit_cost,
        is_taxable: Number(line.tax_rate||0)>0,
        tax_rate: Number(line.tax_rate||0),
      };
    });
    if (!items.length) return fail("items[0].quantity", "Add at least one valid item.");
    const expenseIndex = validIndexes.find((index) => {
      const line = lines[index];
      const product = productRows.find(row => row.id === line.product_id);
      return destinationFor(routingFor(line)) === "DIRECT_USE" && product?.catalog_type === "HOTEL" && product.inventory_treatment !== "FIXED_ASSET" && !line.expense_account_id;
    });
    if (expenseIndex !== undefined) return fail(`items[${expenseIndex}].expense_account_id`, "Choose an expense destination for each Hotel Direct Use item in the selected department.");
    const costIndex = validIndexes.find((index) => Number(lines[index].unit_cost) <= 0);
    if (costIndex !== undefined) return fail(`items[${costIndex}].unit_cost`, "Unit cost must be greater than zero for every received item.");
    fieldErrors.clear();
    try {
      await receive.mutateAsync({
        payload: {
          source_type: historical ? "HISTORICAL_ENTRY" : "LIVE",
          market_list_id: marketListMode ? marketListId : undefined,
          supplier_id: supplierId,
          business_unit_id: businessUnitId,
          department_id: departmentId,
          location_id: locationId,
          received_at: new Date(receivedAt).toISOString(),
          external_reference: reference || null,
          warehouse_id: hasWarehouse ? warehouseId : null,
          notes: notes || null,
          ...receivingBillingPayload(billing),
          items,
        },
      });
      onClose();
    } catch (error) {
      const info = readPurchasingError(error);
      fieldErrors.show(mapPurchasingFieldPaths(info, (path) => path.replace(/^items\[(\d+)\]/, (_, index: string) => `items[${validIndexes[Number(index)] ?? Number(index)}]`)));
    }
  };
  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-w-[1440px]">
        <DialogHeader>
          <DialogTitle>{marketListMode ? "Receiving from Market List" : "Create Direct Receiving Draft"}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {fieldErrors.message && <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{fieldErrors.message}</div>}
          {hasPermission("receiving.post") && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={historical} onChange={event => setHistorical(event.target.checked)}/> Historical entry (Draft → Post)</label>}
          {historical && <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-900">Choose the exact past business date. The period must be open and allow backdated entries; normal receiving approval is skipped.</div>}
          {!historical && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-900">
            Use this only when goods/services are received without a Purchase
            Order. Saving creates a <strong>Draft RR</strong>; it must follow
            Store and PM/Camp Boss approval by two different people before posting.
          </div>}
          {marketListMode && <div><SearchableSelect label="Approved Market List" required dataField="market_list_id" invalid={Boolean(fieldErrors.errors.market_list_id)} value={marketListId} options={(marketLists.data ?? []).map((row: any)=>({id:row.id,label:`${row.ml_number} · ${row.request_date}`}))} onChange={setMarketListId}/>{fieldErrors.fieldError("market_list_id")}</div>}
          {supplierQuery.isError && <p role="alert" className="text-sm text-red-700">Suppliers could not load. <button type="button" className="underline" onClick={() => void supplierQuery.refetch()}>Retry</button></p>}
          <div className="grid gap-3 md:grid-cols-2">
            <div><SearchableSelect
              label="Supplier"
              required
              dataField="supplier_id"
              invalid={Boolean(fieldErrors.errors.supplier_id)}
              value={supplierId}
              disabled={supplierQuery.isLoading}
              placeholder={supplierQuery.isLoading ? "Loading suppliers…" : "Type supplier code or name..."}
              options={(suppliers as any[]).map(option)}
              onChange={setSupplierId}
            />{fieldErrors.fieldError("supplier_id")}</div>
            <div><SearchableSelect
              label="Business Unit"
              dataField="business_unit_id"
              invalid={Boolean(fieldErrors.errors.business_unit_id)}
              disabled={marketListMode}
              value={businessUnitId}
              placeholder="Type business unit..."
              options={(businessUnits.data ?? []).map(option)}
              onChange={(id) => {
                setBusinessUnitId(id);
                setDepartmentId(undefined);
                setLocationId(undefined);
              }}
            />{fieldErrors.fieldError("business_unit_id")}</div>
            <div><SearchableSelect
              label="Department"
              dataField="department_id"
              invalid={Boolean(fieldErrors.errors.department_id)}
              disabled={marketListMode || !locationId || departments.isLoading}
              value={departmentId}
              placeholder="Type department..."
              options={(departments.data ?? []).map(option)}
              onChange={setDepartmentId}
            />{fieldErrors.fieldError("department_id")}</div>
            <div><SearchableSelect
              label="Location"
              dataField="location_id"
              invalid={Boolean(fieldErrors.errors.location_id)}
              disabled={marketListMode}
              value={locationId}
              placeholder="Type location..."
              options={(locations.data ?? []).map(option)}
              onChange={id=>{setLocationId(id);setDepartmentId(undefined);setWarehouseId(undefined)}}
            />{fieldErrors.fieldError("location_id")}</div>
            <label className="text-xs font-medium text-slate-700">
              Receipt Date
              <input
                type="datetime-local" disabled={!historical}
                data-accounting-date="true"
                data-min-date="2026-01-01"
                data-field="received_at"
                min="2026-01-01T00:00"
                className={`mt-1 ${PURCHASING_FIELD}`}
                value={receivedAt}
                onChange={(e) => setReceivedAt(e.target.value)}
              />{fieldErrors.fieldError("received_at")}
              {!historical && <span className="mt-1 block text-[11px] text-slate-500">Current receipts use today’s business date.</span>}
            </label>
            <label className="text-xs font-medium text-slate-700">
              Delivery Note / Reference
              <input
                className={`mt-1 ${PURCHASING_FIELD}`}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            {hasWarehouse && (
              <div><SearchableSelect
                label="Warehouse"
                dataField="warehouse_id"
                invalid={Boolean(fieldErrors.errors.warehouse_id)}
                value={warehouseId}
                placeholder="Type warehouse code or name..."
                options={(warehouses as any[]).filter(row => row.is_active && Number(row.location_id) === locationId).map(option)}
                onChange={setWarehouseId}
              />{fieldErrors.fieldError("warehouse_id")}</div>
            )}
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs">Item catalog<select className="ml-2 rounded border p-2" value={catalogType} onChange={e=>setCatalogType(e.target.value as "CATERING"|"HOTEL"|"ALL")}><option value="ALL">All Buy Items</option><option value="CATERING">Catering Items</option><option value="HOTEL">Hotel Items</option></select></label>
              <Button type="button" size="sm" variant="outline" disabled={!locationId || applyingLastPrices || !lines.some((line) => line.product_id > 0)} onClick={() => void applyLocationPrices()}>{applyingLastPrices ? "Loading prices…" : "Use last prices for this location"}</Button>
            </div>
            <table className="receiving-lines receiving-lines-direct">
              <colgroup><col/><col className="rl-destination"/><col className="rl-unit"/><col className="rl-quantity"/><col className="rl-cost"/><col className="rl-tax-rate"/><col className="rl-amount"/><col className="rl-total"/><col className="rl-action"/></colgroup>
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2 text-left">Product</th>
                  <th className="p-2 text-left">Destination</th>
                  <th>UOM</th>
                  <th>Qty</th>
                  <th className="whitespace-nowrap">Unit Cost</th>
                  <th title="Provisional PPN rate; confirmed in AP">PPN %</th>
                  <th>PPN</th>
                  <th>Line Total</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  const product = productRows.find(
                    (p) => p.id === line.product_id,
                  );
                  const base = line.quantity * line.unit_cost;
                  const lineTax = base * Number(line.tax_rate||0)/100;
                  return (
                    <tr key={index} className="border-t">
                      <td className="p-2">
                        <ProductCombobox
                          disabled={marketListMode}
                          catalogType={catalogType === "ALL" ? undefined : catalogType}
                          products={productRows}
                          remote={!marketListMode}
                          locationId={locationId}
                          businessUnitId={businessUnitId}
                          value={line.product_id || undefined}
                          onChange={(id) =>
                            patch(index, { product_id: id || 0 })
                          }
                          onSelect={product => { rememberProduct(product); patch(index, {product_id:product.id, destination_type:null, destination_override_reason:null, expense_account_id:product.purchase_account_id ?? null, unit_cost:suggestedPrice(product), tax_rate:product.is_taxable?Number(product.tax_rate??0):0}); }}
                        />

                      </td>
                      <td className="p-2"><div data-field={`items[${index}].destination_type`}><ReceivingDestinationField name={product?.name ?? `item ${index+1}`} line={routingFor(line)} preview={accountPreviews.byProduct.get(line.product_id)} onChange={value => patch(index, value)}/>{fieldErrors.fieldError(`items[${index}].destination_type`)}</div></td>
                      <td>{product?.uom ?? "—"}</td>
                      <td className="p-2">
                        <QuantityInput
                          value={line.quantity}
                          dataField={`items[${index}].quantity`}
                          invalid={Boolean(fieldErrors.errors[`items[${index}].quantity`])}
                          onValueChange={(value) =>
                            patch(index, { quantity: value })
                          }
                        />{fieldErrors.fieldError(`items[${index}].quantity`)}
                      </td>
                      <td className="p-2">
                        <CurrencyInput
                          value={line.unit_cost}
                          dataField={`items[${index}].unit_cost`}
                          invalid={Boolean(fieldErrors.errors[`items[${index}].unit_cost`])}
                          onValueChange={(value) =>
                            patch(index, { unit_cost: value })
                          }
                        />{fieldErrors.fieldError(`items[${index}].unit_cost`)}
                        {(() => { const suggested = Number(product?.suggested_unit_cost ?? product?.location_last_purchase_price ?? 0); const label = priceSourceLabel(product); if (!suggested || !label) return null; const variance = Number(line.unit_cost) > 0 ? Math.abs(Number(line.unit_cost) - suggested) / suggested : 0; return <div className={`mt-1 text-[11px] ${variance > 0.25 ? "font-medium text-amber-700" : "text-slate-500"}`} title={product?.suggested_price_reference ?? undefined}>{label}: Rp {money(suggested)}{variance > 0.25 ? " · differs from history" : ""}</div>; })()}
                        {destinationFor(routingFor(line)) === "DIRECT_USE" && product?.inventory_treatment !== "FIXED_ASSET" && <label className="block text-xs">Expense destination<select aria-label="Department expense destination" data-field={`items[${index}].expense_account_id`} className={`w-full rounded border p-1 ${fieldErrors.errors[`items[${index}].expense_account_id`] ? "border-red-500 ring-2 ring-red-200" : ""}`} value={line.expense_account_id ?? ""} onChange={e=>patch(index,{expense_account_id:Number(e.target.value)||null})}><option value="">{catalogType === "HOTEL" ? "Choose department expense" : "Item expense mapping"}</option>{expenseAccounts.data?.map(account=><option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}</select>{fieldErrors.fieldError(`items[${index}].expense_account_id`)}</label>}
                      </td>
                      <td>
                        <input aria-label={`PPN rate for item ${index+1}`} type="number" min="0" max="100" step="0.01" className={PURCHASING_SMALL_INPUT} value={line.tax_rate??0} onChange={event=>patch(index,{tax_rate:Number(event.target.value)})}/>

                      </td>
                      <td className="text-right">{money(lineTax)}</td>
                      <td className="text-right font-medium">
                        {money(base + lineTax)}
                      </td>
                      <td className="p-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove item ${index + 1}`}
                          title="Remove item"
                          onClick={() =>
                            setLines((current) =>
                              current.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <Trash2 size={14}/>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-start justify-between">
            <Button
              variant="outline"
              disabled={marketListMode}
              onClick={() =>
                setLines((current) => [
                  ...current,
                  { product_id: 0, quantity: 1, unit_cost: 0 },
                ])
              }
            >
              Add Item
            </Button>
            <div className="min-w-64 space-y-1 text-right text-xs tabular-nums">
              <div className="flex justify-between gap-8">
                <span>Subtotal</span>
                <strong>{money(subtotal)}</strong>
              </div>
              <div className="flex justify-between gap-8">
                <span>PPN</span>
                <strong>{money(tax)}</strong>
              </div>
              <div className="flex justify-between gap-8 border-t pt-2 text-sm">
                <span>Grand Total</span>
                <strong>{money(subtotal + tax)}</strong>
              </div>
            </div>
          </div>
          <div data-field="billing"><ReceivingBillingFields value={billing} onChange={setBilling} subtotal={subtotal} tax={tax} open={open}/>{fieldErrors.fieldError("billing")}</div>
          <label className="block text-xs font-medium text-slate-700">
            Notes
            <textarea
              className={`mt-1 ${PURCHASING_TEXTAREA}`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={receive.isPending} onClick={submit}>
            {historical ? "Save Historical Entry" : "Save RR Draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


