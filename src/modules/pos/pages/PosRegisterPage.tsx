import { discountFor } from "../checkoutTypes";
import DataWorkspace from "@/components/workspace/DataWorkspace";
import CurrencyInput from "@/components/form/CurrencyInput";
import { useMemo, useState, useRef, useEffect, useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Minus, Plus, Receipt, ShoppingCart, Trash2, CopyPlus } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Card from "@/components/ui/Card";
import Loading from "@/components/ui/Loading";
import Badge from "@/components/ui/Badge";
import Button from "@/components/ui/Button";
import SearchableSelect from "@/components/form/SearchableSelect";
import PosCustomerField from "../components/PosCustomerField";
import useAuthStore from "@/store/auth";
import useFormRecovery from "@/hooks/useFormRecovery";
import CateringBillingFields from "../components/CateringBillingFields";
import { emptyBilling, type BillingDetails, type CateringProfile, type ServiceDetails } from "../cateringTypes";
import { browserDraftStorage, draftKey, readDraft } from "@/utils/formDraftStorage";
import { canAccess } from "@/lib/access";
import { operationsApi } from "../operationsApi";
import { hotelOutletContext } from "../outletContext";
import { posApi, type PosItemIn, type PosPaymentMethod, type PosTransactionType } from "../api";

const POS_ROLES = ["SYSTEM_ADMINISTRATOR", "WAREHOUSE", "FINANCE", "GENERAL_MANAGER", "AUDITOR"];
const money = (v: unknown) => "Rp " + Number(v ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const input = "h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm";

interface CartLine extends ServiceDetails { catering_shared?: boolean; line_key?: string; sales_location_id?: number; sales_business_unit_id?: number; department_id?: number; catalog_type?: string; product_id: number; product_code: string; product_name: string; group_name: string; uom: string; quantity: number; unit_price: number; service_charge_rate: number; tax_rate: number; tax_type?: string; is_taxable: boolean; sale_available: boolean; }

type PosDraft = { guestCount?:string; discountPresetId?:string; billingDetails?:BillingDetails; saleDate?:string; notes?:string; posTableId?: number; cashierSessionId?: number; eventName?: string; orderRequestKey?: string; customerId?: number; invoiceDueDate?: string; receivableAccountId?: number; orderLocationId?: number; orderDepartmentId?: number; revenueAccountId?: number; pendingDraftId?: number; transactionType: PosTransactionType; locationId?: number; departmentId?: number; tableNumber: string; search: string; groupFilter: string; cart: CartLine[]; discount: string; paymentMethod: PosPaymentMethod; amountReceived: string };
const validDraft = (value: unknown): value is PosDraft => {
  if (!value || typeof value !== "object") return false;
  const d = value as PosDraft;
  return ["POS", "INVOICE"].includes(d.transactionType) && ["CASH", "CARD", "BANK_TRANSFER"].includes(d.paymentMethod)
    && [d.tableNumber, d.search, d.groupFilter, d.discount, d.amountReceived].every(v => typeof v === "string")
    && [d.locationId, d.departmentId, d.orderLocationId, d.orderDepartmentId, d.revenueAccountId, d.pendingDraftId, d.customerId, d.receivableAccountId, d.posTableId, d.cashierSessionId].every(v => v === undefined || (Number.isInteger(v) && v > 0))
    && (d.guestCount===undefined||typeof d.guestCount==="string")
    && [d.eventName,d.orderRequestKey].every(v=>v===undefined||typeof v==="string")
    && (d.discountPresetId===undefined||typeof d.discountPresetId==="string")
    && [d.saleDate,d.notes].every(v=>v===undefined||typeof v==='string')
    && (d.billingDetails===undefined || (d.billingDetails!==null && typeof d.billingDetails==='object' && ['phr','standard'].includes(d.billingDetails.template) && Object.entries(d.billingDetails).every(([key,value])=>key==='contract_date'?(value===null||typeof value==='string'):typeof value==='string')))
    && Array.isArray(d.cart) && d.cart.every(l => l && Number.isInteger(l.product_id) && l.product_id > 0
      && [l.quantity, l.unit_price, l.service_charge_rate, l.tax_rate].every(v => Number.isFinite(v) && v >= 0)
      && [l.description,l.registration_number,l.service_period_from,l.service_period_to].every(v=>v==null||typeof v==='string')
      && (l.line_key === undefined || typeof l.line_key === "string")
      && l.quantity > 0 && [l.product_code, l.product_name, l.group_name, l.uom].every(v => typeof v === "string")
      && typeof l.is_taxable === "boolean" && typeof l.sale_available === "boolean");
};
export default function PosRegisterPage() {
  const owner = useAuthStore(state => state.user?.id ?? state.user?.username);
  const [params] = useSearchParams();
  const orderId = Number(params.get("order")) || undefined;
  const loaded = useQuery({queryKey:["pos-continue", owner, orderId],queryFn:async()=>(await posApi.detail(orderId!)).data,enabled:Boolean(orderId)});
  if(orderId && (loaded.isLoading || !loaded.data) && !loaded.isError) return <Loading/>;
  if(orderId && (loaded.isError || loaded.data?.status!=="DRAFT")) return <p role="alert">This order cannot be continued. <Link to="/pos/operations">Back to outlet operations</Link></p>;
  return <DataWorkspace area="POS"><PosRegister key={`${owner ?? "anonymous"}:${orderId ?? "new"}`} existing={orderId ? loaded.data : undefined} defaultLocation={Number(params.get("location"))||undefined} defaultOutlet={Number(params.get("outlet"))||undefined}/></DataWorkspace>;
}
function PosRegister({existing,defaultLocation,defaultOutlet}:{existing?:any;defaultLocation?:number;defaultOutlet?:number}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const user = useAuthStore((state) => state.user);
  const recoveryName=existing ? `pos:order:${existing.id}` : "pos:register";
  const [initial] = useState(() => {
    const owner = user?.id ?? user?.username, storage = browserDraftStorage();
    const saved=owner != null && storage ? readDraft(storage, draftKey(String(owner), recoveryName), validDraft) : null;
    if(saved)return saved;
    if(!existing)return null;
    return {guestCount:existing.guest_count==null?"":String(existing.guest_count),discountPresetId:existing.checkout_snapshot?.discount_preset?.id,billingDetails:existing.billing_details??undefined,saleDate:existing.sale_date,notes:existing.notes??"",transactionType:existing.transaction_type,pendingDraftId:existing.id,locationId:existing.location_id,departmentId:existing.department_id,
      orderLocationId:existing.location_id,orderDepartmentId:existing.department_id,revenueAccountId:existing.revenue_account_id??undefined,
      customerId:existing.customer_id??undefined,invoiceDueDate:existing.invoice_due_date||"",receivableAccountId:existing.receivable_account_id??undefined,
      posTableId:existing.pos_table_id??undefined,cashierSessionId:existing.cashier_session_id??undefined,eventName:existing.event_name||"",orderRequestKey:existing.order_request_key,
      tableNumber:existing.table_number||"",search:"",groupFilter:"",discount:String(existing.discount_amount||""),paymentMethod:existing.payment_method||"CASH",amountReceived:"",
      cart:existing.items.map((line:any)=>({description:line.description??undefined,registration_number:line.registration_number??undefined,service_period_from:line.service_period_from,service_period_to:line.service_period_to,product_id:line.product_id,product_code:line.product_code||"",product_name:line.product_name||"",group_name:"",uom:line.uom||"",
        sales_location_id:existing.location_id,sales_business_unit_id:existing.business_unit_id,department_id:existing.department_id,
        quantity:Number(line.quantity),unit_price:Number(line.unit_price),service_charge_rate:Number(line.service_charge_rate||0),tax_rate:Number(line.tax_rate||0),tax_type:line.tax_type,is_taxable:Number(line.tax_rate||0)>0,sale_available:true}))} as PosDraft;
  });
  const canSell = canAccess(user, POS_ROLES, "pos.sell");
  const [transactionType, setTransactionType] = useState<PosTransactionType>(initial?.transactionType ?? "POS");
  const [locationId, setLocationId] = useState<number | undefined>(initial?.locationId ?? defaultLocation);
  const [tableNumber, setTableNumber] = useState(initial?.tableNumber ?? "");
  const [search, setSearch] = useState(initial?.search ?? "");
  const [groupFilter, setGroupFilter] = useState(initial?.groupFilter ?? "");
  const [cart, setCart] = useState<CartLine[]>(() => (initial?.cart ?? []).map(line => ({...line, line_key: crypto.randomUUID()})));
  const [discountPresetId,setDiscountPresetId]=useState(initial?.discountPresetId??"");
  const [discount, setDiscount] = useState(initial?.discount ?? "");
  const [paymentMethod, setPaymentMethod] = useState<PosPaymentMethod>(initial?.paymentMethod ?? "CASH");
  const [amountReceived, setAmountReceived] = useState(initial?.amountReceived ?? "");
  const [error, setError] = useState("");
  const [queueNumber, setQueueNumber] = useState("");
  const [lastNumber, setLastNumber] = useState("");

  const [departmentId, setDepartmentId] = useState<number | undefined>(initial?.departmentId ?? defaultOutlet);
  const [orderLocationId, setOrderLocationId] = useState<number | undefined>(initial?.orderLocationId ?? (initial?.cart.length ? initial.locationId : undefined));
  const [orderDepartmentId, setOrderDepartmentId] = useState<number | undefined>(initial?.orderDepartmentId ?? (initial?.cart.length ? initial.departmentId : undefined));
  const [revenueAccountId, setRevenueAccountId] = useState<number | undefined>(initial?.revenueAccountId);
  const [billingDetails,setBillingDetails]=useState<BillingDetails>(initial?.billingDetails??{...emptyBilling});
  const [saleDate,setSaleDate]=useState(initial?.saleDate??new Date().toLocaleDateString('en-CA'));
  const [notes,setNotes]=useState(initial?.notes??"");
  const [changingContext,setChangingContext]=useState(false);
  const contextRequest=useRef(0);
  const defaultsApplied=useRef(initial?.locationId);
  const [customerId, setCustomerId] = useState<number | undefined>(initial?.customerId);
  const [invoiceDueDate, setInvoiceDueDate] = useState(initial?.invoiceDueDate ?? "");
  const [receivableAccountId, setReceivableAccountId] = useState<number | undefined>(initial?.receivableAccountId);
  const billingQuery = useQuery({ queryKey: ["pos-billing-options", user?.id], queryFn: async () => (await posApi.billingOptions()).data, enabled: transactionType === "INVOICE" });
  const [guestCount,setGuestCount]=useState(initial?.guestCount??(existing?.guest_count==null?"":String(existing.guest_count)));
  const validGuestCount=guestCount!==""&&Number.isInteger(Number(guestCount))&&Number(guestCount)>0&&Number(guestCount)<=2147483647;
  const [posTableId,setPosTableId]=useState<number|undefined>(initial?.posTableId);
  const [cashierSessionId,setCashierSessionId]=useState<number|undefined>(initial?.cashierSessionId);
  const [eventName,setEventName]=useState(initial?.eventName??"");
  const [orderRequestKey,setOrderRequestKey]=useState(initial?.orderRequestKey??crypto.randomUUID());
  const [pendingDraftId, setPendingDraftId] = useState<number | undefined>(initial?.pendingDraftId);
  const saleLocationId = orderLocationId ?? cart.find(line => line.sales_location_id)?.sales_location_id;
  const saleDepartmentId = orderDepartmentId ?? cart.find(line => line.department_id)?.department_id;
  const recovery = useFormRecovery(recoveryName, { guestCount,discountPresetId,billingDetails,saleDate,notes,posTableId, cashierSessionId, eventName, orderRequestKey, transactionType, locationId, departmentId, orderLocationId, orderDepartmentId, revenueAccountId, pendingDraftId, customerId, invoiceDueDate, receivableAccountId, tableNumber, search, groupFilter, cart, discount, paymentMethod, amountReceived }, true, validDraft);
  const optionsQuery = useQuery({ queryKey: ["pos-options", user?.id], queryFn: async () => (await posApi.options()).data });
  const locations = useMemo(() => optionsQuery.data?.locations ?? [], [optionsQuery.data]);
  const cateringInvoice = transactionType === "INVOICE" && locations.find((l: any) => l.id === (saleLocationId ?? locationId))?.catalog_type === "CATERING";
  const selectedLocation = locations.find((l: any) => l.id === locationId);
  const hotelOutletsRequired = Boolean(selectedLocation?.catalog_type === "HOTEL");
  const cateringMode = transactionType === "INVOICE" || selectedLocation?.catalog_type === "CATERING";
  const checkoutLabel = transactionType === "POS" ? (cateringMode ? "Post Cash Sale" : "Take Number & Pay") : "Post Invoice (AR)";
  const flowHint = transactionType === "POS"
    ? (cateringMode ? "Select location → add items → receive payment → post" : "Select table → add menu → take number → pay")
    : "Select customer → add items → set due date/AR → post invoice";
  const hotelSelection=hotelOutletContext(optionsQuery.data,locationId,departmentId);
  const operations=useQuery({queryKey:["pos-operations",user?.id,locationId,departmentId],queryFn:async()=>(await operationsApi.context({location_id:locationId!,department_id:departmentId!})).data,enabled:hotelSelection.valid,refetchInterval:15000});
  const managed=hotelOutletsRequired&&transactionType==="POS";
  const checkoutQuery=useQuery({queryKey:["pos-checkout",user?.id,locationId,departmentId],queryFn:async()=>(await operationsApi.checkoutOptions({location_id:locationId!,department_id:departmentId!})).data,enabled:managed&&hotelSelection.valid});
  const presets=checkoutQuery.data?.configuration?.discount_presets.filter(p=>p.enabled)??[];
  const selectedPreset=presets.find(p=>p.id===discountPresetId);
  const paymentMethods=checkoutQuery.data?.configuration?.payment_methods.filter(p=>p.enabled)??[];
  const myShift=operations.data?.shifts.find(r=>r.status==="OPEN"&&r.cashier_id===user?.id);
  const mode=operations.data?.order_mode;
  const menuReady=!managed||Boolean(mode&&(mode!=="TABLE"||(posTableId&&validGuestCount)));
  const selectedTable=operations.data?.tables.find(t=>t.id===posTableId);
  const operationsLink=hotelSelection.href;
  const departments = useMemo(() => (optionsQuery.data?.departments ?? []).filter((d: any) => !locationId || d.location_id === locationId).filter((d: any) => !hotelOutletsRequired || (d.is_outlet && d.is_fnb_outlet)).filter((d: any, i: number, all: any[]) => all.findIndex(x => x.id === d.id) === i), [optionsQuery.data, locationId, hotelOutletsRequired]);
  const orderLocations = locations.filter((location: any) => cart.every(line => (!line.sales_business_unit_id || line.sales_business_unit_id === location.business_unit_id) && (!line.catalog_type || !location.catalog_type || line.catalog_type === location.catalog_type)));
  const orderDepartments = useMemo(() => (optionsQuery.data?.departments ?? []).filter((d: any) => d.location_id === saleLocationId && (!hotelOutletsRequired || (d.is_outlet && d.is_fnb_outlet))), [optionsQuery.data, saleLocationId, hotelOutletsRequired]);
  const revenueQuery = useQuery({ queryKey: ["pos-revenue-accounts", user?.id, saleLocationId], queryFn: async () => (await posApi.revenueAccounts(saleLocationId)).data, enabled: Boolean(saleLocationId) });
  const revenueAccounts = useMemo(() => revenueQuery.data ?? [], [revenueQuery.data]);

  const productsQuery = useQuery({
    queryKey: ["pos-products", user?.id, locationId, departmentId, transactionType, search],
    enabled: Boolean(selectedLocation && (!hotelOutletsRequired || hotelSelection.valid)),
    queryFn: async () => {
      const items = [];
      let page = 1, hasNext = true;
      while (hasNext) {
        const { data } = await posApi.products({ transaction_type:transactionType, location_id: locationId, department_id: departmentId, search: search.trim() || undefined, page, page_size: 200 });
        items.push(...data.items);
        hasNext = data.has_next;
        page += 1;
      }
      return { items };
    },
  });
  const products: any[] = useMemo(() => productsQuery.data?.items ?? [], [productsQuery.data?.items]);
  const groups = useMemo(() => Array.from(new Set(products.map((p) => p.group_name).filter(Boolean))) as string[], [products]);
  const visibleProducts = groupFilter ? products.filter((p) => p.group_name === groupFilter) : products;
  const subtotal = cart.reduce((sum, line) => sum + line.quantity * line.unit_price, 0);
  const discountValue = managed?discountFor(subtotal,selectedPreset):Math.max(0, Math.min(Number(discount) || 0, subtotal));
  let allocatedDiscount = 0;
  const tax = cart.reduce((sum, line, index) => {
    const gross = Math.round(line.quantity * line.unit_price * 100) / 100;
    const share = index === cart.length - 1 ? discountValue - allocatedDiscount : Math.min(discountValue - allocatedDiscount, Math.round(discountValue * gross / (subtotal || 1) * 100) / 100);
    allocatedDiscount += share;
    const base = line.tax_type === "PBJT" ? Math.max(0, gross - share + Math.round(gross * line.service_charge_rate) / 100) : gross;
    return sum + (line.is_taxable ? Math.round(base * line.tax_rate) / 100 : 0);
  }, 0);
  const taxLabel = cart.some(line => line.tax_type === "PBJT") ? (cart.some(line => line.is_taxable && line.tax_type !== "PBJT") ? "PBJT / PPN" : "PBJT") : "Tax";
  const serviceCharge=cart.reduce((sum,line)=>sum+Math.round(line.quantity*line.unit_price*line.service_charge_rate)/100,0);
  const total = subtotal - discountValue + tax + serviceCharge;
  const change = paymentMethod === "CASH" ? Math.max((Number(amountReceived) || 0) - total, 0) : 0;
  const inCart = (id: number) => cart.find((line) => line.product_id === id);

  const addToCart = (product: any) => {
    setError("");
    if (!product.sale_available) return;
    if (!menuReady) return setError("Choose a table and enter the number of guests before adding menu items.");
    if (!selectedLocation || (hotelOutletsRequired && !hotelSelection.valid)) return setError("Select the location and hotel outlet before adding a menu item.");
    if (!product.catering_shared && product.sales_location_id && product.sales_location_id !== locationId) return setError("Menu belongs to another sales location.");
    if (!product.catering_shared && product.department_id && product.department_id !== departmentId) return setError("Menu belongs to another outlet.");
    const conflict = cart.length > 0 && (
      (!product.catering_shared && product.sales_location_id && saleLocationId && product.sales_location_id !== saleLocationId)
      || (!product.catering_shared && product.department_id && saleDepartmentId && product.department_id !== saleDepartmentId)
      || cart.some(line => (line.catalog_type && product.catalog_type && line.catalog_type !== product.catalog_type)
        || (line.sales_business_unit_id && product.sales_business_unit_id && line.sales_business_unit_id !== product.sales_business_unit_id)));
    if (conflict) return setError("This menu belongs to another location, business unit or department. Use a separate order.");
    if (!cart.length) { setOrderLocationId(locationId); setOrderDepartmentId(departmentId ?? (product.catering_shared?undefined:product.department_id)); if(!cateringInvoice)setRevenueAccountId(undefined); }
    const existing = inCart(product.product_id);
    // Catering/service sales: allow same service as a separate line (different price/period/description).
    // Hotel quick-POS keeps merge-by-product for speed.
    const allowSeparateLine = cateringMode || cateringInvoice;
    if (existing && !allowSeparateLine) {
      setCart((rows) => rows.map((line) => line.line_key === existing.line_key ? { ...line, quantity: line.quantity + 1 } : line));
      return;
    }
    setCart((rows) => [...rows, { description:cateringInvoice?product.product_name:undefined,catering_shared:product.catering_shared,line_key: crypto.randomUUID(), sales_location_id: product.catering_shared?locationId:product.sales_location_id ?? undefined, sales_business_unit_id: product.sales_business_unit_id ?? undefined, department_id: product.catering_shared?departmentId:product.department_id ?? undefined, catalog_type: product.catalog_type, product_id: product.product_id, product_code: product.product_code, product_name: product.product_name, group_name: product.group_name, uom: product.uom, quantity: 1, unit_price: Number(product.selling_price ?? 0), service_charge_rate:Number(product.service_charge_rate??0), tax_rate: Number(product.tax_rate ?? 0), tax_type: product.tax_type, is_taxable: Boolean(product.is_taxable), sale_available: Boolean(product.sale_available) }]);
  };
  const changeQty = (key: string | undefined, delta: number) => {
    const next = cart.map(line => line.line_key === key ? { ...line, quantity: Math.max(0, line.quantity + delta) } : line).filter(line => line.quantity > 0);
    if (!next.length) { clear(); return; }
    setCart(next);
  };
  const clear = () => { recovery.clear(); if(existing){navigate(hotelSelection.valid?operationsLink:"/pos/sales");return;} setPosTableId(undefined);setGuestCount("");setCashierSessionId(undefined);setEventName("");setOrderRequestKey(crypto.randomUUID()); setCart([]); setPendingDraftId(undefined); setOrderLocationId(locationId); setOrderDepartmentId(departmentId); setRevenueAccountId(undefined); setDiscount("");setDiscountPresetId(""); setAmountReceived(""); setQueueNumber(""); setLastNumber(""); setNotes(""); if(cateringInvoice&&profileQuery.data)applyDefaults(profileQuery.data,false); };

  const invoiceItems = ():PosItemIn[] => cart.map(line=>({product_id:line.product_id,quantity:line.quantity,unit_price:line.unit_price,...(cateringInvoice?{description:line.description,registration_number:line.registration_number,service_period_from:line.service_period_from||null,service_period_to:line.service_period_to||null,uom:line.uom}:{})}));
  const profileQuery=useQuery<CateringProfile>({queryKey:["catering-billing",user?.id,locationId],queryFn:async()=>(await posApi.cateringSettings(locationId!)).data,enabled:cateringInvoice&&Boolean(locationId)});
  const busy=changingContext;
  const chooseCustomer=(id:number|undefined)=>{setCustomerId(id);const customer=billingQuery.data?.customers?.find((c:{id:number})=>c.id===id);setBillingDetails(value=>({...value,billing_name:customer?.name||"",billing_address:customer?.address||""}));};
  const applyDefaults=useCallback((profile:CateringProfile, keepFields:boolean)=>{
    const config=profile.configuration;
    const customer=billingQuery.data?.customers?.find((c:{id:number})=>c.id===config.customer_id);
    if(!keepFields){
      setCustomerId(config.customer_id??undefined);
      setBillingDetails({...emptyBilling,...config.billing,billing_name:config.billing.billing_name||customer?.name||"",billing_address:config.billing.billing_address||customer?.address||""});
      setRevenueAccountId(config.revenue_account_id??undefined);setReceivableAccountId(config.receivable_account_id??undefined);
      if(config.payment_term_days!=null){const due=new Date(`${saleDate}T00:00:00Z`);due.setUTCDate(due.getUTCDate()+config.payment_term_days);setInvoiceDueDate(due.toISOString().slice(0,10));}
    }
  },[billingQuery.data,saleDate]);
  useEffect(()=>{
    if(!cateringInvoice||!locationId||!profileQuery.data||cart.length||pendingDraftId||defaultsApplied.current===locationId)return;
    defaultsApplied.current=locationId;
    applyDefaults(profileQuery.data,false);
    setDepartmentId(profileQuery.data.configuration.department_id??undefined);
    setOrderDepartmentId(profileQuery.data.configuration.department_id??undefined);
    setOrderLocationId(locationId);
  },[cateringInvoice,locationId,profileQuery.data,cart.length,pendingDraftId,applyDefaults]);
  const changeLocation=async(value:number|undefined, targetDepartment?:number, departmentChange=false)=>{
    if(!value)return;
    const target=locations.find((loc:any)=>loc.id===value);
    const canMove=transactionType==="INVOICE"&&target?.catalog_type==="CATERING"&&(!cart.length||cateringInvoice)&&!cashierSessionId;
    if(!canMove){
      if(cart.length||pendingDraftId||existing){setError("Clear or complete the current order before changing location.");return;}
      setLocationId(value);setOrderLocationId(value);setDepartmentId(undefined);setOrderDepartmentId(undefined);setPosTableId(undefined);setGuestCount("");setCashierSessionId(undefined);setEventName("");setOrderRequestKey(crypto.randomUUID());setGroupFilter("");setError("");return;
    }
    const request=++contextRequest.current;setChangingContext(true);setError("");
    try{
      const {data:profile}=await posApi.cateringSettings(value) as {data:CateringProfile};
      const dept=departmentChange?targetDepartment:profile.configuration.department_id??undefined;
      const {data:context}=await posApi.validateCateringLocation(value,{department_id:dept,items:invoiceItems()});
      if(request!==contextRequest.current)return;
      setLocationId(value);setOrderLocationId(value);setDepartmentId(context.department_id??undefined);setOrderDepartmentId(context.department_id??undefined);
      setCart(rows=>rows.map(line=>({...line,sales_location_id:value,sales_business_unit_id:context.business_unit_id??undefined,department_id:context.department_id??undefined})));
      defaultsApplied.current=value;applyDefaults(profile,cart.length>0||Boolean(pendingDraftId));setGroupFilter("");
    }catch(e:any){if(request===contextRequest.current)setError(e?.response?.data?.detail||"Could not validate services at the selected location.");}
    finally{if(request===contextRequest.current)setChangingContext(false);}
  };
  const persistOrder = async () => {
    if(changingContext)throw new Error("Wait for location validation to finish.");
    if (!saleLocationId) throw new Error("Choose the order location for menus shared across locations.");
    if (hotelOutletsRequired && !saleDepartmentId) throw new Error("Choose a hotel outlet for this order.");
    if (!revenueAccountId) throw new Error("Choose a revenue account.");
    if(managed && (!mode || !myShift))throw new Error("Configure the outlet and open your cashier shift in Outlet Operations first.");
    if(managed && mode==="TABLE" && !posTableId)throw new Error("Choose an available table.");
    if(managed && ((mode==="TABLE"&&!validGuestCount)||(guestCount!==""&&!validGuestCount)))throw new Error("Enter a positive whole number of guests.");
    if(managed && mode==="EVENT" && !eventName.trim())throw new Error("Enter the banquet event name.");
    if (cart.some(line => !Number.isFinite(line.unit_price) || line.unit_price <= 0)) throw new Error("Enter a unit price greater than zero for every item.");
    if(cateringInvoice&&cart.some(line=>line.quantity<=0||!line.uom.trim()||(line.service_period_from&&line.service_period_to&&line.service_period_to<line.service_period_from)))throw new Error("Enter positive quantities, a unit, and a valid service period for every line.");
    if(managed&&(!checkoutQuery.data?.version||checkoutQuery.isError))throw new Error("Load the outlet checkout settings before saving or settling.");
    if(managed&&discountPresetId&&!selectedPreset)throw new Error("The discount preset is unavailable. Select an active preset or No discount.");
    const checkoutFields=managed?{guest_count:guestCount===""?null:Number(guestCount),discount_preset_id:discountPresetId||null,checkout_version:checkoutQuery.data!.version}:{};
    const items = invoiceItems();
    const invoiceFields=cateringInvoice?{billing_details:billingDetails,sale_date:saleDate,notes,location_id:saleLocationId,department_id:saleDepartmentId??null}:{};
    let created;
    if (pendingDraftId) {
      created = (await posApi.update(pendingDraftId, { ...checkoutFields,...invoiceFields,revenue_account_id: revenueAccountId, customer_id: customerId, invoice_due_date: invoiceDueDate || undefined, receivable_account_id: receivableAccountId, items })).data;
    } else {
      created = (await posApi.create({ ...checkoutFields,location_id: saleLocationId, department_id: saleDepartmentId,...invoiceFields, ...(managed?{cashier_session_id:myShift!.id,pos_table_id:posTableId,event_name:eventName.trim()||undefined,order_request_key:orderRequestKey}:{}), revenue_account_id: revenueAccountId, customer_id: customerId, invoice_due_date: invoiceDueDate || undefined, receivable_account_id: receivableAccountId, transaction_type: transactionType, items })).data;
      setPendingDraftId(created.id);setCashierSessionId(created.cashier_session_id??undefined);
    }
    const metadata = (await posApi.metadata(created.id, { transaction_type: transactionType, table_number: transactionType === "POS" ? (managed ? (created.table_number||null) : tableNumber.trim()) : null, queue_number: created.transaction_number })).data;
    return { created, metadata };
  };
  const createAndPost = useMutation({
    mutationFn: async () => {
      if(managed&&!paymentMethods.some(p=>p.method===paymentMethod))throw new Error("Choose an enabled payment method for this outlet.");
      const { created, metadata } = await persistOrder();
      const posted = (await posApi.post(created.id, { revenue_account_id: revenueAccountId, customer_id: customerId, invoice_due_date: invoiceDueDate || undefined, receivable_account_id: receivableAccountId, payment_method: paymentMethod, payment_received: transactionType === "POS" ? (paymentMethod === "CASH" ? Number(amountReceived) : total) : undefined, ...(managed?{discount_preset_id:discountPresetId||null,checkout_version:checkoutQuery.data!.version}:{discount_amount: discountValue > 0 ? discountValue : null}) })).data;
      return { created, metadata, posted };
    },
    onSuccess: ({ created, metadata }) => { clear(); setQueueNumber(metadata.queue_number || created.transaction_number); setLastNumber(metadata.transaction_number || created.transaction_number); void queryClient.invalidateQueries({ queryKey: ["pos-products"] }); void queryClient.invalidateQueries({ queryKey: ["pos-sales"] }); void queryClient.invalidateQueries({queryKey:["pos-operations"]});void queryClient.invalidateQueries({queryKey:["pos-outlet-report"]}); void queryClient.invalidateQueries({ queryKey: ["ar-reporting"] }); },
    onError: (e: any) => setError(e?.response?.data?.detail || e?.message || "Transaction failed"),
  });
  const saveDraft = useMutation({
    mutationFn: persistOrder,
    onSuccess: () => { clear(); navigate("/pos/sales"); },
    onError: (e: any) => setError(e?.response?.data?.detail || e?.message || "Could not save draft"),
  });

  const missing: string[] = [];
  if (!saleLocationId) missing.push("sales location");
  if (hotelOutletsRequired && !saleDepartmentId) missing.push("hotel outlet");
  if (!revenueAccountId) missing.push("revenue account");
  if (transactionType === "POS" && !managed && !cateringMode && !tableNumber.trim()) missing.push("table/queue number");
  if (transactionType === "POS" && managed && mode === "TABLE" && !posTableId) missing.push("table");
  if (transactionType === "POS" && managed && mode === "TABLE" && !validGuestCount) missing.push("guest count");
  if (transactionType === "POS" && managed && !myShift) missing.push("open cashier shift");
  if (transactionType === "INVOICE" && !customerId) missing.push("customer");
  if (transactionType === "INVOICE" && !invoiceDueDate) missing.push("invoice due date");
  if (transactionType === "INVOICE" && !receivableAccountId && !billingQuery.data?.default_receivable_account_id) missing.push("receivable (AR) account");
  if (!cart.length) missing.push("at least one item");
  if (transactionType === "POS" && managed && !paymentMethods.some(p => p.method === paymentMethod)) missing.push("enabled payment method");
  if (transactionType === "POS" && paymentMethod === "CASH" && Number(amountReceived) < total) missing.push("cash received >= total");

  const checkout = () => {
    setError("");
    if(managed&&!paymentMethods.some(p=>p.method===paymentMethod))return setError("Choose an enabled payment method for this outlet.");
    if (!canSell) return setError("You do not have permission to sell.");
    if (!saleLocationId) return setError("Choose the order sales location.");
    if (hotelOutletsRequired && !saleDepartmentId) return setError("Choose a hotel outlet before checkout.");
    if (!revenueAccountId) return setError("Choose a revenue account.");
    if (transactionType === "POS" && !managed && !cateringMode && !tableNumber.trim()) return setError("Enter a table/queue number.");
    if (managed && mode==="TABLE" && (!posTableId || !validGuestCount)) return setError("Select a table and enter guest count.");
    if (managed && !myShift) return setError("Open your cashier shift before taking orders.");
    if (!cart.length) return setError("Add at least one menu item.");
    if (transactionType === "INVOICE" && (!customerId || !invoiceDueDate)) return setError("Choose the customer and invoice due date.");
    if (transactionType === "INVOICE" && !receivableAccountId && !billingQuery.data?.default_receivable_account_id) return setError("Choose a receivable (AR) account.");
    if (transactionType === "POS" && paymentMethod === "CASH" && Number(amountReceived) < total) return setError("Cash received must cover the total.");
    createAndPost.mutate();
  };

  return (
    <div className="space-y-6">
      <PageHeader title={existing?`Continue ${existing.transaction_number}`:"Point of Sales"} actions={hotelSelection.valid?<Link className="text-sm text-emerald-700 underline" to={operationsLink}>Outlet operations</Link>:undefined} description="Create customer invoices or record paid POS sales." />
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={Boolean(pendingDraftId||existing)} onClick={() => { if (new Set(cart.map(line => line.product_id)).size !== cart.length) { setError("Separate-price lines require a Catering invoice. Remove repeated menu lines before switching to POS."); return; } setTransactionType("POS"); }} className={`rounded-lg px-4 py-2 text-sm font-semibold ${transactionType === "POS" ? "bg-[#0F6758] text-white" : "bg-slate-100 text-slate-600"}`}>POS (Paid Now)</button>
          <button type="button" disabled={Boolean(pendingDraftId||existing)} onClick={() => setTransactionType("INVOICE")} className={`rounded-lg px-4 py-2 text-sm font-semibold ${transactionType === "INVOICE" ? "bg-[#0F6758] text-white" : "bg-slate-100 text-slate-600"}`}>Catering Invoice (AR)</button>
          <div className="ml-auto text-xs text-slate-500">{flowHint}</div>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <SearchableSelect label="Sales location" required value={locationId} options={locations} placeholder="Choose sales location" disabled={busy} onChange={value=>{void changeLocation(value);}} />
          <SearchableSelect label={hotelOutletsRequired ? "Hotel outlet" : "Department / outlet"} required={hotelOutletsRequired} value={departmentId} options={departments.map((d: any) => ({...d, label: d.display_name ?? d.name}))} placeholder={hotelOutletsRequired ? "Select Restaurant, Café, Banquet..." : "Choose department (optional)"} disabled={busy} onChange={(value) => { if(cateringInvoice&&locationId){void changeLocation(locationId,value,true);return;} if(cart.length || pendingDraftId || existing) {setError("Clear or complete the current order before changing outlet.");return;} setDepartmentId(value);setOrderDepartmentId(value);setPosTableId(undefined);setGuestCount("");setCashierSessionId(undefined);setEventName("");setOrderRequestKey(crypto.randomUUID());setGroupFilter("");setError("");}} />
          {transactionType === "POS" && !managed ? <div><label className="mb-1 block text-xs font-medium text-slate-500">{cateringMode ? "Reference / table (optional)" : "Table / queue no."} {!cateringMode && <span className="text-red-500">*</span>}</label><input className={input} value={tableNumber} onChange={(e) => setTableNumber(e.target.value)} placeholder={cateringMode ? "e.g. counter / event ref" : "e.g. M-01 / 12"} /></div> : transactionType === "INVOICE" ? <div className="rounded-md border border-dashed border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">Invoice will be posted as customer receivable (AR). No cash receipt now.</div> : null}
        </div>
      </Card>
      {cateringInvoice&&locationId&&<div className="space-y-3">
        <div className="flex items-center gap-3 text-sm"><span>Invoice jasa Catering</span>{profileQuery.data?.can_manage&&<Link className="text-emerald-700 underline" to={`/settings/pos?location=${locationId}`}>Location billing settings</Link>}<button type="button" className="text-emerald-700 underline" disabled={busy||!profileQuery.data} onClick={()=>profileQuery.data&&applyDefaults(profileQuery.data,false)}>Use location defaults</button></div>

        {profileQuery.isError&&<p role="alert" className="text-sm text-red-700">Could not load location billing settings. Refresh after the database migration.</p>}
      </div>}
      {managed&&checkoutQuery.isError&&<p role="alert" className="text-sm text-red-700">Checkout settings could not load. <button type="button" className="underline" onClick={()=>void checkoutQuery.refetch()}>Retry</button></p>}
      {managed&&departmentId&&<Card className="p-3 space-y-2">
        {operations.isError?<p role="alert" className="text-sm text-red-700">Outlet controls could not load. Check migration and refresh.</p>:<div className="flex flex-wrap items-end gap-3">
          <div className="text-sm">{mode||"Outlet not configured"} · {myShift?`My shift #${myShift.id}`:"No open cashier shift"} <Link className="ml-2 text-emerald-700 underline" to={operationsLink}>Manage shift / tables</Link></div>
          {mode!=="EVENT"&&<SearchableSelect label={mode==="TABLE"?"Table":"Table (optional)"} required={mode==="TABLE"} value={posTableId} disabled={Boolean(pendingDraftId)} options={(operations.data?.tables??[]).filter(t=>t.is_active&&(t.status==="AVAILABLE"||t.order_id===pendingDraftId)).map(t=>({id:t.id,name:t.name}))} onChange={setPosTableId}/>}
          {mode==="EVENT"&&<input aria-label="Event name" className={input} maxLength={200} placeholder="Banquet / event name" value={eventName} disabled={Boolean(pendingDraftId)} onChange={e=>setEventName(e.target.value)}/>}
          <label className="text-xs font-medium text-slate-600">{mode==="TABLE"?"Guests":"Guests (optional)"}<input aria-label="Number of guests" type="number" inputMode="numeric" min={1} max={2147483647} step={1} required={mode==="TABLE"} className={`${input} mt-1 w-32`} placeholder="Guests" value={guestCount} disabled={busy||saveDraft.isPending||createAndPost.isPending||(mode==="TABLE"&&!posTableId)} onChange={e=>{setGuestCount(e.target.value);setError("");}}/></label>
          {selectedTable&&<span className="text-xs text-slate-500">{selectedTable.seats} seats</span>}
        </div>}
      </Card>}
      {optionsQuery.isError&&<p role="alert" className="text-sm text-red-700">Sales locations could not load. <button type="button" className="underline" onClick={()=>void optionsQuery.refetch()}>Retry</button></p>}
      {!optionsQuery.isLoading&&!optionsQuery.isError&&locations.length===0&&<p role="status" className="text-sm text-slate-600">No accessible sales locations. Check this account's business unit and location assignments.</p>}
      {hotelOutletsRequired && !departmentId && <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">Select the outlet first. Its menu and sales will be recorded separately from other hotel outlets.</p>}
      {managed&&mode==="TABLE"&&<p role="status" className="text-sm text-slate-600">{!posTableId?"1. Choose a table":!validGuestCount?"2. Enter the number of guests":"3. Choose food and drinks"}</p>}
      {error&&cart.length===0&&<p role="alert" className="text-sm text-red-700">{error}</p>}
      {recovery.failed && <p className="text-xs text-amber-700">Browser storage is unavailable. Save Draft before leaving this page.</p>}
      {queueNumber && <Card className="flex items-center justify-between border-emerald-200 bg-emerald-50 p-4"><div><div className="text-xs uppercase tracking-wide text-emerald-700">{transactionType === "POS" ? "Queue / Receipt No." : "Invoice No."}</div><div className="mt-1 text-2xl font-bold text-emerald-800">{queueNumber}</div><div className="text-xs text-emerald-700 mt-1">{transactionType === "INVOICE" ? "Posted to AR + journal (see Sales for detail)." : "Posted to journal."}</div></div>{transactionType === "POS" && tableNumber && <Badge variant="success">Table {tableNumber}</Badge>}</Card>}

      <div className={cateringInvoice?"grid gap-4":"grid gap-4 lg:grid-cols-[1fr_390px]"}>
        <Card className="p-4">
          <input className={`${input} mb-3`} placeholder="Search menu, code, or category" value={search} onChange={(e) => setSearch(e.target.value)} />
          {groups.length > 0 && <div className="mb-3 flex flex-wrap gap-1.5"><button type="button" onClick={() => setGroupFilter("")} className={`rounded-full px-3 py-1 text-xs font-medium ${!groupFilter ? "bg-[#0F6758] text-white" : "bg-slate-100 text-slate-600"}`}>All</button>{groups.map((g) => <button key={g} type="button" onClick={() => setGroupFilter(g)} className={`rounded-full px-3 py-1 text-xs font-medium ${groupFilter === g ? "bg-[#0F6758] text-white" : "bg-slate-100 text-slate-600"}`}>{g}</button>)}</div>}
          {productsQuery.isError && <p className="text-sm text-red-600">Could not load SELL items. Refresh and check your sales location.</p>}
          {!productsQuery.isLoading && !productsQuery.isError && locationId && (!hotelOutletsRequired || departmentId) && products.length === 0 && <p className="p-4 text-sm text-slate-500">No SELL items available. Register menus and selling prices in Sell Item Master for this location / outlet.</p>}
          {productsQuery.isLoading ? <Loading /> : <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">{visibleProducts.map((product) => <button key={product.product_id} type="button" disabled={busy || !menuReady || !product.sale_available} onClick={() => addToCart(product)} className="flex h-24 flex-col justify-between rounded-lg border border-slate-200 p-2.5 text-left hover:border-[#0F6758] disabled:opacity-40"><div><div className="line-clamp-2 text-xs font-semibold">{product.product_name}</div><div className="text-[10px] text-slate-400">{!product.sale_available ? (Number(product.selling_price) <= 0 ? "Set selling price" : (product.unavailable_reason || "Tax posting pending")) : product.group_name || product.product_code}</div></div><div className="flex items-center justify-between"><span className="text-sm font-bold text-[#0F6758]">{money(product.selling_price)}</span><span className="text-[10px] text-slate-500">{product.uom}</span></div></button>)}</div>}
        </Card>
        <Card className="h-fit p-4">
          <div className="mb-3 flex items-center justify-between"><div className="flex items-center gap-2 text-sm font-semibold"><ShoppingCart className="h-4 w-4 text-[#0F6758]" />Order</div>{cart.length > 0 && <button type="button" onClick={clear} className="text-xs text-slate-500">Clear</button>}</div>
          {cateringMode && <div className="mb-2 text-[11px] text-slate-500">Same service but different price/period? Click the item again to add a separate line, then edit the unit price/description.</div>}
          {cart.length > 0 && <div className="mb-3 space-y-2">
            {(cateringInvoice || pendingDraftId || cart.some(line => line.sales_location_id)) ? <div className="text-xs text-slate-600">Sales location: <strong>{locations.find((l: any) => l.id === saleLocationId)?.name || "Item Master location"}</strong></div> : <SearchableSelect label="Order sales location" value={saleLocationId} options={orderLocations} placeholder="Choose order location" onChange={value => { setOrderLocationId(value); setOrderDepartmentId(undefined); setRevenueAccountId(undefined); }} />}
            {(cateringInvoice || pendingDraftId || cart.some(line => line.department_id)) ? <div className="text-xs text-slate-600">Department / outlet: <strong>{orderDepartments.find((d: any) => d.id === saleDepartmentId)?.display_name || orderDepartments.find((d: any) => d.id === saleDepartmentId)?.name || "Item Master department"}</strong></div> : <SearchableSelect label="Order department / outlet" value={saleDepartmentId} options={orderDepartments} placeholder="Choose order department" onChange={setOrderDepartmentId} />}
            <SearchableSelect label="Revenue account" required value={revenueAccountId} options={revenueAccounts} placeholder="Choose revenue account" onChange={setRevenueAccountId} />
          </div>}
          {(cart.length > 0 || cateringInvoice) && transactionType === "INVOICE" && <div className="mb-3 space-y-2 rounded-md border border-amber-100 bg-amber-50/40 p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-amber-800">Customer / AR (required to post invoice)</div>
            <PosCustomerField value={customerId} onChange={cateringInvoice?chooseCustomer:setCustomerId} customers={billingQuery.data?.customers ?? []} canCreate={canSell} />
            <div><label className="mb-1 block text-xs">Invoice due date <span className="text-red-500">*</span></label><input aria-label="Invoice due date" type="date" className={input} value={invoiceDueDate} onChange={event => setInvoiceDueDate(event.target.value)} /></div>
            <SearchableSelect<number> label="Receivable (AR) account" required value={receivableAccountId ?? billingQuery.data?.default_receivable_account_id ?? undefined} options={billingQuery.data?.receivable_accounts ?? []} placeholder="Piutang Usaha" onChange={setReceivableAccountId} />
            <div className="text-[11px] text-slate-500">Posting creates a customer receivable (AR) + balanced journal. Payment is received later in AR.</div>
          </div>}
          {cateringInvoice&&<div className="mb-4 space-y-3"><label className="block text-xs">Invoice date<input type="date" className={input} value={saleDate} onChange={e=>setSaleDate(e.target.value)}/></label><CateringBillingFields value={billingDetails} onChange={setBillingDetails} disabled={busy||saveDraft.isPending||createAndPost.isPending}/><label className="block text-xs">Invoice description<textarea className={`${input} !h-16 py-1`} value={notes} onChange={e=>setNotes(e.target.value)} maxLength={1000}/></label></div>}
          <fieldset disabled={busy||saveDraft.isPending||createAndPost.isPending} className="space-y-2">{cart.length === 0 && <div className="rounded-md border border-dashed p-6 text-center text-xs text-slate-500">{locationId ? "Select items from the menu to start." : "Choose a sales location first, then select items."}</div>}{cart.map((line) => { const lineBase = line.quantity * line.unit_price; const lineTax = line.is_taxable ? lineBase * (Number(line.tax_rate||0)/100) : 0; const lineSvc = lineBase * (Number(line.service_charge_rate||0)/100); return <div key={line.line_key} className="rounded-md border p-2"><div className="flex justify-between gap-2"><div className="min-w-0"><div className="truncate text-xs font-semibold">{line.product_name}</div>{cateringMode ? <label className="mt-1 flex items-center gap-2 text-[10px] text-slate-500"><span>Unit price / {line.uom}</span><CurrencyInput value={line.unit_price} disabled={!canSell || saveDraft.isPending || createAndPost.isPending} className="!h-8 !w-40 text-xs" onValueChange={value => setCart(rows => rows.map(item => item.line_key === line.line_key ? {...item, unit_price:value} : item))}/></label> : <div className="text-[10px] text-slate-400">{money(line.unit_price)} / {line.uom} {line.is_taxable && line.tax_rate ? `· tax ${line.tax_rate}%` : ""}</div>}</div><div className="flex items-start gap-2">{cateringMode && <button type="button" aria-label={`Duplicate line ${line.product_name}`} title="Add separate line (same service, different price/period)" disabled={!canSell || saveDraft.isPending || createAndPost.isPending} onClick={() => setCart(rows => [...rows, {...line, line_key:crypto.randomUUID(), quantity:1, registration_number:"", service_period_from:null, service_period_to:null}])} className="text-slate-400 hover:text-emerald-700"><CopyPlus className="h-4 w-4"/></button>}<button type="button" aria-label={`Remove ${line.product_name}`} onClick={() => changeQty(line.line_key, -line.quantity)} className="text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></div></div>{cateringInvoice&&<div className="mt-2 grid gap-2 sm:grid-cols-3">
            <label className="text-xs sm:col-span-3">Service description<textarea className={`${input} !h-14 py-1`} maxLength={1000} value={line.description??line.product_name} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,description:e.target.value}:item))}/></label>
            <label className="text-xs">Registration / reference<input className={input} maxLength={150} value={line.registration_number??""} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,registration_number:e.target.value}:item))}/></label>
            <label className="text-xs">Service period from<input type="date" className={input} value={line.service_period_from??""} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,service_period_from:e.target.value||null}:item))}/></label>
            <label className="text-xs">Service period to<input type="date" className={input} value={line.service_period_to??""} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,service_period_to:e.target.value||null}:item))}/></label>
            <label className="text-xs">Quantity<input type="number" className={input} min="0.0001" step="any" value={line.quantity} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,quantity:Number(e.target.value)}:item))}/></label>
            <label className="text-xs">Unit<input className={input} maxLength={30} value={line.uom} onChange={e=>setCart(rows=>rows.map(item=>item.line_key===line.line_key?{...item,uom:e.target.value}:item))}/></label>
          </div>}
          <div className="mt-2 flex items-center justify-between"><div className="flex items-center gap-1"><button type="button" onClick={() => changeQty(line.line_key, -1)} className="grid h-7 w-7 place-items-center rounded border"><Minus className="h-3.5 w-3.5" /></button><span className="w-8 text-center text-sm">{line.quantity}</span><button type="button" onClick={() => changeQty(line.line_key, 1)} className="grid h-7 w-7 place-items-center rounded border"><Plus className="h-3.5 w-3.5" /></button></div><div className="text-right"><div className="text-sm font-semibold">{money(lineBase)}</div>{(lineTax>0||lineSvc>0) && <div className="text-[10px] text-slate-500">{lineSvc>0?`svc ${money(lineSvc)} `:""}{lineTax>0?`tax ${money(lineTax)}`:""}</div>}</div></div></div>; })}</fieldset>
          <div className="mt-4 space-y-2 border-t pt-3 text-sm"><div className="flex justify-between"><span>Subtotal</span><span>{money(subtotal)}</span></div><div className="flex items-center justify-between"><span>Discount</span>{managed?<select aria-label="Discount preset" className="h-9 max-w-64 rounded border px-2 text-sm" value={discountPresetId} disabled={checkoutQuery.isLoading||checkoutQuery.isError} onChange={e=>setDiscountPresetId(e.target.value)}><option value="">No discount</option>{discountPresetId&&!selectedPreset&&<option value={discountPresetId} disabled>Unavailable preset — choose again</option>}{presets.map(p=><option key={p.id} value={p.id}>{p.name} · {p.kind==='PERCENT'?`${p.value}%`:money(p.value)}</option>)}</select>:<input className="h-9 w-32 rounded border px-2 text-right" type="number" min={0} value={discount} onChange={(e) => setDiscount(e.target.value)} />}</div><div className="flex justify-between"><span>Service charge</span><span>{money(serviceCharge)}</span></div><div className="flex justify-between"><span>{taxLabel}</span><span>{money(tax)}</span></div><div className="flex justify-between border-t pt-2 text-base font-bold"><span>Total</span><span>{money(total)}</span></div></div>
          {transactionType === "POS" && <div className="mt-4 space-y-2"><select aria-label="Payment method" className={input} value={managed&&!paymentMethods.some(p=>p.method===paymentMethod)?"":paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as PosPaymentMethod)}>{managed?<><option value="" disabled>Choose payment method</option>{paymentMethods.map(p=><option key={p.method} value={p.method}>{p.method==='BANK_TRANSFER'?'Bank Transfer':p.method==='CARD'?'Card':'Cash'}</option>)}</>:<><option value="CASH">Cash</option><option value="CARD">Card</option><option value="BANK_TRANSFER">Bank Transfer</option></>}</select>{paymentMethod === "CASH" && <><input className={input} type="number" min={0} placeholder="Cash received" value={amountReceived} onChange={(e) => setAmountReceived(e.target.value)} /><div className="flex justify-between text-xs text-slate-500"><span>Change</span><span>{money(change)}</span></div></>}</div>}
          {error && <div className="mt-3 rounded-md bg-red-50 p-2 text-xs text-red-700">{error}</div>}
          {lastNumber && <div className="mt-3 rounded-md bg-emerald-50 p-2 text-xs text-emerald-700">Saved: <strong>{lastNumber}</strong></div>}
          {missing.length > 0 && <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">Before posting: {missing.join(", ")}.</div>}
          <div className="mt-4 grid grid-cols-2 gap-2"><Button variant="outline" disabled={busy || !cart.length || saveDraft.isPending || createAndPost.isPending} onClick={() => saveDraft.mutate()}>Save Draft</Button><Button variant="primary" disabled={busy || missing.length > 0 || createAndPost.isPending || saveDraft.isPending || !canSell} onClick={checkout}><Receipt className="h-4 w-4" /> {checkoutLabel}</Button></div>
        </Card>
      </div>
    </div>
  );
}

