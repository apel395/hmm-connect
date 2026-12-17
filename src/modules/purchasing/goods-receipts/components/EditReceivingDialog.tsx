import "../receiving-lines.css";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { toast } from "sonner";
import Button from "@/components/ui/Button";
import Dialog, { DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import CurrencyInput from "@/components/form/CurrencyInput";
import QuantityInput from "@/components/form/QuantityInput";
import { Trash2 } from "lucide-react";
import ProductCombobox, { type ProductComboboxOption } from "@/components/form/ProductCombobox";
import SearchableSelect from "@/components/form/SearchableSelect";
import { useWarehouses } from "@/modules/master/warehouses/hooks/useWarehouses";
import { filterBusinessUnits, listDepartments, listLocations } from "@/modules/admin/organization/api";
import { useSuppliers } from "@/modules/master/suppliers/hooks/useSuppliers";
import { useUpdateGoodsReceipt, useCorrectHistoricalReceipt } from "../hooks/useGoodsReceipts";
import type { GoodsReceipt } from "../types";
import ReceivingDestinationField from "./ReceivingDestinationField";
import ReceivingBillingFields from "./ReceivingBillingFields";
import { useReceivingAccountPreview } from "../useReceivingAccountPreview";
import { emptyReceivingBilling, fromReceiptBilling, receivingBillingPayload, validateReceivingBilling, type ReceivingBilling } from "../billing";
import { destinationFor, destinationError } from "../destination";
import { mapPurchasingFieldPaths, readPurchasingError, usePurchasingFieldErrors } from "../../fieldErrors";
import { PURCHASING_FIELD, PURCHASING_SMALL_INPUT, PURCHASING_TEXTAREA } from "../../components/purchasingFields";

function localDateTime(value: string) {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
const money = (value: number) => value.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function EditReceivingDialog({ open, receipt, onClose }:{ open:boolean; receipt:GoodsReceipt; onClose:()=>void }) {
  const { data: warehouses = [] } = useWarehouses();
  const update = useUpdateGoodsReceipt();
  const historicalCorrection = useCorrectHistoricalReceipt();
  const historical = receipt.status === "POSTED" && receipt.source_type === "HISTORICAL_ENTRY";
  const [correctionReason,setCorrectionReason]=useState("");
  const [supplierId,setSupplierId]=useState<number|null>(null);
  const [businessUnitId,setBusinessUnitId]=useState<number|null>(null);
  const [departmentId,setDepartmentId]=useState<number|null>(null);
  const [receivedAt,setReceivedAt]=useState("");
  const [reference,setReference]=useState("");
  const [warehouseId,setWarehouseId]=useState<number|null>(null);
  const [locationId,setLocationId]=useState<number|null>(null);
  const [notes,setNotes]=useState("");
  const [billing,setBilling]=useState(emptyReceivingBilling);
  const fieldErrors=usePurchasingFieldErrors(open);
  const [items,setItems]=useState<any[]>([]);
  const accountPreviews = useReceivingAccountPreview(items.map(item => item.product_id), locationId, open);
  const [productRows,setProductRows]=useState<ProductComboboxOption[]>([]);
  const nextNewId=useRef(0);
  const directReceipt=!receipt.purchase_order_id && !receipt.market_list_id;
  const supplierQuery = useSuppliers("",100,open && historical);
  const businessUnits = useQuery({queryKey:["receiving-historical-business-units"],queryFn:()=>filterBusinessUnits({is_active:true}),enabled:open && historical});
  const departments = useQuery({queryKey:["receiving-historical-departments",businessUnitId,locationId],queryFn:()=>listDepartments({business_unit_id:businessUnitId??undefined,location_id:locationId??undefined,is_active:true}),enabled:open && historical && !!businessUnitId && !!locationId});
  const locations=useQuery({queryKey:["receiving-edit-locations",businessUnitId],queryFn:()=>listLocations({business_unit_id:businessUnitId??undefined,is_active:true,assigned_only:true}),enabled:open && directReceipt && !!businessUnitId});
  const [catalogType,setCatalogType]=useState<"CATERING" | "HOTEL" | "ALL">("ALL");
  const hasWarehouse = items.some(item => destinationFor(item) === "WAREHOUSE");
  const hasDirectUse = items.some(item => destinationFor(item) === "DIRECT_USE" && item.inventory_treatment !== "FIXED_ASSET");
  const expenses=useQuery({queryKey:["receiving-expense-accounts"],queryFn:()=>getAllAccountLookup({account_type:"EXPENSE",is_active:true,is_posting:true}),enabled:open && hasDirectUse});

  useEffect(()=>{
    if(!open)return;
    setReceivedAt(localDateTime(receipt.received_at));
    setCorrectionReason("");
    setSupplierId(receipt.supplier_id??null);
    setBusinessUnitId(receipt.business_unit_id??null);
    setDepartmentId(receipt.department_id??null);
    setReference(receipt.external_reference ?? receipt.delivery_note_number ?? "");
    setWarehouseId(receipt.warehouse_id ?? null);
    setLocationId(receipt.location_id ?? null);
    setNotes(receipt.notes ?? "");
    setBilling(fromReceiptBilling(receipt));
    setCatalogType("ALL");
    setProductRows(receipt.items.map(item=>({id:item.product_id,code:item.product_code,name:item.product_name,uom:item.uom??undefined,catalog_type:item.catalog_type,inventory_treatment:item.inventory_treatment,purchase_account_id:item.purchase_account_id,is_taxable:item.is_taxable,tax_rate:item.tax_rate})));
    setItems(receipt.items.map(item=>({
      row_key:`existing-${item.id}`,item_id:item.id,original_item_id:item.id,original_product_id:item.product_id,product_id:item.product_id, catalog_type:item.catalog_type, inventory_treatment:item.inventory_treatment, product_name:item.product_name, product_code:item.product_code, uom:item.uom,
      destination_type:item.destination_type ?? (receipt.destination_type === "DIRECT_USE" ? "DIRECT_USE" : "WAREHOUSE"),
      original_destination:item.destination_type ?? (receipt.destination_type === "DIRECT_USE" ? "DIRECT_USE" : "WAREHOUSE"),
      destination_override_reason:item.destination_override_reason ?? null,
      quantity:Number(item.quantity), unit_cost:Number(item.unit_cost), expense_account_id:item.expense_account_id ?? null,
      is_taxable:Boolean(item.is_taxable), tax_rate:Number(item.tax_rate ?? 0),
    })));
  },[open,receipt]);

  const patch=(key:string,values:any)=>setItems(current=>current.map(item=>item.row_key===key?{...item,...values}:item));
  const addItem=()=>setItems(current=>[...current,{row_key:`new-${++nextNewId.current}`,product_id:0,quantity:1,unit_cost:0,is_taxable:false,tax_rate:0,destination_type:null,destination_override_reason:null,expense_account_id:null}]);
  const subtotal=items.reduce((sum,item)=>sum+Number(item.quantity||0)*Number(item.unit_cost||0),0);
  const tax=items.reduce((sum,item)=>sum+Number(item.quantity||0)*Number(item.unit_cost||0)*(item.is_taxable?Number(item.tax_rate||0):0)/100,0);
  const save=async()=>{
    const fail=(field:string,message:string)=>{fieldErrors.setLocal(field,message);return undefined};
    if(receipt.status!=="DRAFT" && !historical)return fail("receiving-action","Posted receiving requires the correction or return workflow");
    if(historical && correctionReason.trim().length<3)return fail("correction_reason","Correction reason is required.");
    if(historical && !supplierId)return fail("supplier_id","Supplier is required.");
    const validateReceipt = () => {
      if(historical && !businessUnitId)return fail("business_unit_id","Business Unit is required.");
      if(historical && !departmentId)return fail("department_id","Department is required.");
      if(historical && !locationId)return fail("location_id","Location is required.");
      if(!items.length)return fail("items","Keep at least one receiving item");
      if(!receivedAt)return fail("received_at","Receipt date is required");
      if(receivedAt < "2026-01-01T00:00")return fail("received_at","Receiving dated before 2026 is excluded from stock.");
      if(hasWarehouse&&!warehouseId)return fail("warehouse_id","Warehouse is required");
      if(directReceipt&&!locationId)return fail("location_id","Location is required");
      const missingProduct=items.findIndex(item=>!item.item_id&&!item.product_id);
      if(missingProduct>=0)return fail(`items[${missingProduct}].product_id`,"Choose an item for every new line");
      const routingIndex=items.findIndex(item=>Boolean(destinationError(item)));
      if(routingIndex>=0)return fail(`items[${routingIndex}].destination_type`,destinationError(items[routingIndex])||"Choose a destination for every receiving item");
      const expenseIndex=items.findIndex(item=>destinationFor(item) === "DIRECT_USE" && item.catalog_type === "HOTEL" && item.inventory_treatment !== "FIXED_ASSET" && !item.expense_account_id);
      if(expenseIndex>=0)return fail(`items[${expenseIndex}].expense_account_id`,"Choose the department expense destination for each Hotel item");
      const quantityIndex=items.findIndex(item=>item.quantity<=0);
      if(quantityIndex>=0)return fail(`items[${quantityIndex}].quantity`,"Quantity must be greater than zero");
      const costIndex=items.findIndex(item=>item.unit_cost<=0);
      if(costIndex>=0)return fail(`items[${costIndex}].unit_cost`,"Unit cost must be greater than zero");
      const billingIssue=validateReceivingBilling(billing,subtotal);
      if(billingIssue)return fail("billing",billingIssue);
      return true;
    };
    fieldErrors.clear();
    const changedDisplayIndexes: number[] = [];
    const addedDisplayIndexes: number[] = [];
    try{
      if(historical){
        const keptIds = new Set(items.filter(item=>item.item_id).map(item=>Number(item.item_id)));
        const removedIds = receipt.items.filter(item=>!keptIds.has(item.id)).map(item=>item.id);
        // A historical reporting correction is not a stock edit. Only send
        // genuinely edited lines; resubmitting every displayed quantity/cost
        // can inadvertently change a legacy source IN after later stock usage.
        const changedLines = items.flatMap((item, displayIndex)=>{
          if(!item.item_id)return [];
          const original=receipt.items.find(row=>row.id===Number(item.item_id));
          if(!original)return [];
          const originalDestination=original.destination_type ??
            (receipt.destination_type==="DIRECT_USE"?"DIRECT_USE":"WAREHOUSE");
          const currentDestination=destinationFor(item);
          const originalOverride=original.destination_override_reason??null;
          const currentOverride=item.destination_override_reason||null;
          const originalExpense=original.expense_account_id??null;
          const currentExpense=currentDestination==="DIRECT_USE"?(item.expense_account_id??null):null;
          const originalTaxable=Boolean(original.is_taxable);
          const currentTaxable=Boolean(item.is_taxable);
          const originalRate=originalTaxable?Number(original.tax_rate??0):0;
          const currentRate=currentTaxable?Number(item.tax_rate??0):0;
          const changed:{
            item_id:number;quantity?:number;unit_cost?:number;
            destination_type?:"WAREHOUSE"|"DIRECT_USE";
            destination_override_reason?:string|null;
            expense_account_id?:number|null;
            is_taxable?:boolean;tax_rate?:number;
          }={item_id:original.id};
          if(Number(item.quantity)!==Number(original.quantity))changed.quantity=Number(item.quantity);
          if(Number(item.unit_cost)!==Number(original.unit_cost))changed.unit_cost=Number(item.unit_cost);
          if(currentDestination && currentDestination!==originalDestination)changed.destination_type=currentDestination;
          if(currentOverride!==originalOverride)changed.destination_override_reason=currentOverride;
          if((currentDestination!==originalDestination || item.expense_account_id!==originalExpense) && currentExpense!==originalExpense)changed.expense_account_id=currentExpense;
          if(currentTaxable!==originalTaxable)changed.is_taxable=currentTaxable;
          if(currentRate!==originalRate)changed.tax_rate=currentRate;
          if(Object.keys(changed).length>1){changedDisplayIndexes.push(displayIndex);return [changed]}
          return [];
        });
        const addedLines=items.flatMap(item=>item.item_id?[]:[{
          product_id:item.product_id,quantity:item.quantity,unit_cost:item.unit_cost,
          destination_type:item.destination_type??null,
          destination_override_reason:item.destination_override_reason||null,
          expense_account_id:destinationFor(item)==="DIRECT_USE"?item.expense_account_id:null,
          is_taxable:Boolean(item.is_taxable),tax_rate:item.is_taxable?item.tax_rate:0,
        }]);
        addedDisplayIndexes.push(...items.map((item, index)=>item.item_id?-1:index).filter(index=>index>=0));
        const changedHeader:{
          supplier_id?:number|null;business_unit_id?:number|null;
          department_id?:number|null;location_id?:number|null;warehouse_id?:number|null;
          received_at?:string;external_reference?:string|null;notes?:string|null;
        }={};
        if(supplierId!==(receipt.supplier_id??null))changedHeader.supplier_id=supplierId;
        if(businessUnitId!==(receipt.business_unit_id??null))changedHeader.business_unit_id=businessUnitId;
        if(departmentId!==(receipt.department_id??null))changedHeader.department_id=departmentId;
        if(locationId!==(receipt.location_id??null))changedHeader.location_id=locationId;
        // Warehouse is physical inventory identity, not the Receiving
        // reporting location. Do not send it unless explicitly changed.
        const proposedWarehouse=hasWarehouse?warehouseId:null;
        if(proposedWarehouse!==(receipt.warehouse_id??null))changedHeader.warehouse_id=proposedWarehouse;
        if(receivedAt!==localDateTime(receipt.received_at))changedHeader.received_at=new Date(receivedAt).toISOString();
        const proposedReference=reference.trim()||null;
        if(proposedReference!==((receipt.external_reference??receipt.delivery_note_number??"").trim()||null))changedHeader.external_reference=proposedReference;
        const proposedNotes=notes.trim()||null;
        if(proposedNotes!==(receipt.notes?.trim()||null))changedHeader.notes=proposedNotes;
        const initialBilling=fromReceiptBilling(receipt);
        const changedBilling:Record<string,string|number|null>={};
        (Object.keys(billing) as Array<keyof ReceivingBilling>).forEach(key=>{
          if(String(billing[key]??"")!==String(initialBilling[key]??"")){
            changedBilling[key]=billing[key];
          }
        });
        if(!changedLines.length&&!addedLines.length&&!removedIds.length&&
           !Object.keys(changedHeader).length&&!Object.keys(changedBilling).length){
          return toast.error("No Receiving changes detected.");
        }
        const supplierOnly = changedHeader.supplier_id != null && Object.keys(changedHeader).length === 1 &&
          !Object.keys(changedBilling).length && !changedLines.length && !addedLines.length && !removedIds.length;
        if(!supplierOnly && !validateReceipt())return;
        await historicalCorrection.mutateAsync({
          id:receipt.id,
          payload:{
            reason:correctionReason.trim(),
            ...changedHeader,
            ...changedBilling,
            remove_item_ids:removedIds,
            items:changedLines,
            add_items:addedLines,
          },
        });
      }else{
        if(!validateReceipt())return;
        await update.mutateAsync({
          id:receipt.id,
          payload:{
            received_at:new Date(receivedAt).toISOString(),
            ...(directReceipt?{location_id:locationId}:{}),
            external_reference:reference.trim()||null,
            warehouse_id:hasWarehouse?warehouseId:null,
            notes:notes.trim()||null,...receivingBillingPayload(billing),
            items:items.map(item=>({...(item.item_id?{item_id:item.item_id}:{product_id:item.product_id}),destination_type:item.destination_type ?? null,destination_override_reason:item.destination_override_reason || null,expense_account_id:destinationFor(item) === "DIRECT_USE" ? item.expense_account_id : null,quantity:item.quantity,unit_cost:item.unit_cost,is_taxable:item.is_taxable,tax_rate:item.is_taxable?item.tax_rate:0})),
          },
        });
      }
      toast.success(historical?"Historical Receiving corrected without Depost/Repost":receipt.approval_status==="APPROVED"?"Receiving updated; approval restarted":"Receiving updated");
      onClose();
    }catch(error){
      const info=readPurchasingError(error);
      fieldErrors.show(mapPurchasingFieldPaths(info,(path)=>{
        const changed=/^items\[(\d+)\]/.exec(path);
        if(changed)return `items[${changedDisplayIndexes[Number(changed[1])]??Number(changed[1])}]${path.slice(changed[0].length)}`;
        const added=/^add_items\[(\d+)\]/.exec(path);
        if(added)return `items[${addedDisplayIndexes[Number(added[1])]??Number(added[1])}]${path.slice(added[0].length)}`;
        return path;
      }));
      toast.error(info.message);
    }
  };

  const originalWarehouse = warehouses.find((row:any)=>row.id===receipt.warehouse_id);
  const physicalWarehouse = warehouses.find((row:any)=>row.id===receipt.physical_stock_warehouse_id);
  const selectedWarehouse = warehouses.find((row:any)=>row.id===warehouseId);
  const correctedRecordedWarehouse = historical && warehouseId!==receipt.warehouse_id;
  const warehouseOptions=warehouses.filter((row:any)=>
    ((row.is_active || row.id===warehouseId) && Number(row.location_id)===locationId)
    || (historical && (row.id===receipt.warehouse_id || row.id===receipt.physical_stock_warehouse_id))
  ).map((row:any)=>({
    id:row.id,
    label:historical && row.id===receipt.physical_stock_warehouse_id
      ? `${row.code} — ${row.name} (original stock ledger)`
      : `${row.code} — ${row.name}`,
    keywords:[row.code??"",row.name??""],
  }));

  return <Dialog open={open} onOpenChange={value=>!value&&onClose()}>
      <DialogContent className="max-h-[92vh] max-w-[1440px] overflow-hidden">
      <DialogHeader><DialogTitle>{historical?"Edit Historical Receiving Report":"Edit Receiving Report"}</DialogTitle></DialogHeader>
      <DialogBody className="space-y-4 overflow-y-auto">
        {fieldErrors.message&&<div role="alert" data-field="receiving-action" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{fieldErrors.message}</div>}
        <div className="rounded border bg-slate-50 p-3 text-sm">
          <div className="font-medium">{receipt.receipt_number}</div>
          <div className="text-slate-600">Source {receipt.purchase_order_number ?? "Direct Receiving"} · Supplier {receipt.supplier_name ?? "—"} · BU {receipt.business_unit_name ?? "—"} · Location {receipt.location_name ?? "—"} · Department {receipt.department_name ?? "—"}</div>
          <div className="mt-1 text-xs text-slate-500">{historical
            ?"Administrator historical correction: Location and recorded Warehouse edits update the Receiving document without transferring stock or changing Inventory balances. Only real item quantity/cost changes affect their original source IN when safe. Linked open journal and untouched invoice draft follow the correction."
            :directReceipt?"Direct Receiving location can be corrected before posting; warehouse must belong to the selected location. Business Unit and Department stay locked. Remove or reselect items below.":"Source organization dimensions and item identity follow the PO / Market List. Lines may be removed before posting."}</div>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm">Receipt Date *<input type="datetime-local" disabled={receipt.source_type === "LIVE"} data-accounting-date={historical ? "false" : "true"} data-min-date="2026-01-01" data-field="received_at" min="2026-01-01T00:00" className={`mt-1 ${PURCHASING_FIELD}`} value={receivedAt} onChange={e=>setReceivedAt(e.target.value)}/></label>
          <label className="text-sm">Delivery Note / Reference<input className={`mt-1 ${PURCHASING_FIELD}`} value={reference} onChange={e=>setReference(e.target.value)}/></label>

          {historical&&<SearchableSelect label="Supplier" required dataField="supplier_id" invalid={Boolean(fieldErrors.errors.supplier_id)} value={supplierId??undefined} placeholder="Choose supplier..." options={(supplierQuery.data??[]).map(row=>({id:row.id,label:row.name,keywords:[row.code??"",row.name]}))} onChange={value=>setSupplierId(value??null)}/>}
          {historical&&<SearchableSelect label="Business Unit" required dataField="business_unit_id" invalid={Boolean(fieldErrors.errors.business_unit_id)} value={businessUnitId??undefined} options={(businessUnits.data??[]).map(row=>({id:row.id,label:row.name,keywords:[row.code,row.name]}))} onChange={value=>{setBusinessUnitId(value??null);setLocationId(null);setDepartmentId(null);if(!historical)setWarehouseId(null);}}/>}
          {directReceipt&&<SearchableSelect label="Location" required dataField="location_id" invalid={Boolean(fieldErrors.errors.location_id)} value={locationId??undefined} placeholder="Type location code or name..." options={(locations.data??[]).map(row=>({id:row.id,label:`${row.code} — ${row.name}`,keywords:[row.code,row.name]}))} onChange={value=>{setLocationId(value??null);if(!historical)setWarehouseId(null);if(historical)setDepartmentId(null);}}/>}
          {historical&&<SearchableSelect label="Department" required dataField="department_id" invalid={Boolean(fieldErrors.errors.department_id)} value={departmentId??undefined} placeholder="Select department..." options={(departments.data??[]).map(row=>({id:row.id,label:row.name,keywords:[row.code,row.name]}))} onChange={value=>setDepartmentId(value??null)}/>}


          {hasWarehouse&&<SearchableSelect label={historical?"Recorded Receiving Warehouse":"Warehouse"} required dataField="warehouse_id" invalid={Boolean(fieldErrors.errors.warehouse_id)} value={warehouseId ?? undefined} placeholder="Type warehouse code or name..." options={warehouseOptions} onChange={value=>setWarehouseId(value ?? null)}/>}
          {historical && hasWarehouse && (
            <div role="status" className="md:col-span-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
              {correctedRecordedWarehouse
                ? <>Historical warehouse reference will change from <strong>{originalWarehouse?.code??receipt.warehouse_id??"—"}</strong> to <strong>{selectedWarehouse?.code??warehouseId??"—"}</strong>. </>
                : <>Historical Receiving warehouse is an editable document reference. </>}
              The original physical stock IN remains in <strong>{physicalWarehouse?.code??receipt.physical_stock_warehouse_code??originalWarehouse?.code??"the original stock warehouse"}</strong>.
              Saving this reference does not create Stock OUT, Return, Depost, transfers, or alter existing Inventory balances.
            </div>
          )} 
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200" data-field="items">
          {directReceipt && <label className="mb-2 block text-xs">Item catalog <select className="ml-2 rounded border p-2" value={catalogType} onChange={e=>setCatalogType(e.target.value as "CATERING"|"HOTEL"|"ALL")}><option value="ALL">All Buy Items</option><option value="CATERING">Catering Items</option><option value="HOTEL">Hotel Items</option></select></label>}
          <table className="receiving-lines receiving-lines-edit">
            <colgroup><col/><col className="rl-destination"/><col className="rl-unit"/><col className="rl-quantity"/><col className="rl-cost"/><col className="rl-tax-rate"/><col className="rl-amount"/><col className="rl-total"/><col className="rl-action"/></colgroup>
            <thead className="bg-slate-50"><tr><th className="p-2 text-left">Product</th><th>Destination</th><th>UOM</th><th>Qty</th><th className="whitespace-nowrap">Unit Cost</th><th title="Provisional PPN rate; confirmed in AP">PPN %</th><th>PPN</th><th>Line Total</th><th/></tr></thead>
            <tbody>{items.map(item=><tr key={item.row_key} className="border-t">
              <td className="p-2">{!directReceipt?<><div className="font-medium">{item.product_name}</div><div className="text-xs text-slate-500">{item.product_code}</div></>:<ProductCombobox remote catalogType={catalogType==="ALL"?undefined:catalogType} products={productRows} value={item.product_id||undefined} onChange={id=>patch(item.row_key,{product_id:id||0,...!id?{item_id:undefined}:{}})} onSelect={product=>{setProductRows(current=>current.some(row=>row.id===product.id)?current:[...current,product]);patch(item.row_key,{item_id:product.id===item.original_product_id?item.original_item_id:undefined,product_id:product.id,product_name:product.name,product_code:product.code,uom:product.uom,catalog_type:product.catalog_type,inventory_treatment:product.inventory_treatment,expense_account_id:product.purchase_account_id??null,unit_cost:Number(product.reference_cost??product.last_purchase_price??0),destination_type:null,destination_override_reason:null,is_taxable:!!product.is_taxable,tax_rate:Number(product.tax_rate??0)});}}/>}</td>
              <td className="p-2"><ReceivingDestinationField name={item.product_name??"New item"} line={item} preview={accountPreviews.byProduct.get(Number(item.product_id))} onChange={value => patch(item.row_key, value)}/></td>
              <td className="text-center">{item.uom??"—"}</td>
              <td className="p-2"><QuantityInput value={item.quantity} dataField={`items[${items.indexOf(item)}].quantity`} invalid={Boolean(fieldErrors.errors[`items[${items.indexOf(item)}].quantity`])} onValueChange={value=>patch(item.row_key,{quantity:value})}/></td>
              <td className="p-2"><CurrencyInput value={item.unit_cost} dataField={`items[${items.indexOf(item)}].unit_cost`} invalid={Boolean(fieldErrors.errors[`items[${items.indexOf(item)}].unit_cost`])} onValueChange={value=>patch(item.row_key,{unit_cost:value})}/>{destinationFor(item)==="DIRECT_USE" && item.inventory_treatment!=="FIXED_ASSET" && <label className="block text-xs">Expense destination<select aria-label={`Expense destination for ${item.product_name??"new item"}`} className="w-full rounded border p-1" value={item.expense_account_id??""} onChange={e=>patch(item.row_key,{expense_account_id:Number(e.target.value)||null})}><option value="">{item.catalog_type==="HOTEL"?"Choose department expense":"Item expense mapping"}</option>{expenses.data?.map(account=><option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}</select></label>}</td>
              <td className="p-2"><input aria-label={`PPN rate for ${item.product_name??"new item"}`} type="number" min="0" max="100" step="0.01" className={PURCHASING_SMALL_INPUT} value={item.is_taxable?item.tax_rate:0} onChange={e=>patch(item.row_key,{tax_rate:Number(e.target.value),is_taxable:Number(e.target.value)>0})}/></td>
              <td className="text-right">{money(Number(item.quantity||0)*Number(item.unit_cost||0)*(item.is_taxable?Number(item.tax_rate||0):0)/100)}</td>
              <td className="text-right font-medium">{money(Number(item.quantity||0)*Number(item.unit_cost||0)*(1+(item.is_taxable?Number(item.tax_rate||0):0)/100))}</td>
              <td className="p-2"><Button size="sm" variant="ghost" disabled={items.length<=1||update.isPending} aria-label={`Remove item ${item.product_name??"new line"}`} title="Remove item" onClick={()=>setItems(current=>current.filter(row=>row.row_key!==item.row_key))}><Trash2 size={14}/></Button></td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="flex items-start justify-between">
          {directReceipt ? <Button variant="outline" onClick={addItem}>Add Item</Button> : <span/>}
          <div className="min-w-64 space-y-1 text-right text-xs tabular-nums">
            <div className="flex justify-between gap-8"><span>Subtotal</span><strong>{money(subtotal)}</strong></div>
            <div className="flex justify-between gap-8"><span>PPN</span><strong>{money(tax)}</strong></div>
            <div className="flex justify-between gap-8 border-t pt-2 text-sm"><span>Grand Total</span><strong>{money(subtotal+tax)}</strong></div>
          </div>
        </div>
        <ReceivingBillingFields value={billing} onChange={setBilling} subtotal={subtotal} tax={tax} open={open}/>
         {historical&&<label className="block text-xs font-medium text-slate-700">Correction reason *
           <textarea data-field="correction_reason" className={`mt-1 min-h-16 w-full rounded-md border p-2 text-[13px] ${fieldErrors.errors.correction_reason?"border-red-500 ring-2 ring-red-200":""}`} maxLength={500} value={correctionReason} onChange={e=>setCorrectionReason(e.target.value)}/>
         </label>}
         <label className="block text-xs font-medium text-slate-700">Notes<textarea className={`mt-1 ${PURCHASING_TEXTAREA}`} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
      </DialogBody>
      <DialogFooter><Button variant="outline" disabled={update.isPending||historicalCorrection.isPending} onClick={onClose}>Cancel</Button><Button loading={update.isPending||historicalCorrection.isPending} onClick={save}>{historical?"Save Historical Correction":receipt.approval_status==="APPROVED"?"Save & Restart Approval":"Save Changes"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}


