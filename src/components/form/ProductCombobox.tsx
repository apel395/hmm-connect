import { subscribeMasterDataChange } from "@/lib/masterDataEvents";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import Dialog, { DialogContent } from "@/components/ui/Dialog";
import { productApi } from "@/modules/master/products/api/productApi";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { FORM_UI } from "@/config/formUi";
import useAuthorization from "@/hooks/useAuthorization";

export interface ProductComboboxOption {
  id: number;
  catalog_type?: "CATERING" | "HOTEL";
  code?: string;
  product_code?: string;
  name?: string;
  product_name?: string;
  description?: string | null;
  uom?: string;
  usage_uom?: string;
  inventory_treatment?: string;
  purchase_account_id?: number | null;
  inventory_account_id?: number | null;
  tax_category?: string;
  is_taxable?: boolean;
  tax_rate?: number | string;
  reference_cost?: number | string;
  reference_cost_source?: string;
  average_purchase_price?: number | string | null;
  last_purchase_price?: number | string | null;
  last_purchase_date?: string | null;
  last_purchase_po_number?: string | null;
  location_last_purchase_price?: number | string | null;
  location_last_purchase_date?: string | null;
  location_last_purchase_receipt_number?: string | null;
  suggested_unit_cost?: number | string | null;
  suggested_price_source?: string | null;
  suggested_price_reference?: string | null;
  suggested_price_date?: string | null;
}

interface Props {
  catalogType?: "CATERING" | "HOTEL";
  value?: number;
  products?: ProductComboboxOption[];
  disabled?: boolean;
  placeholder?: string;
  remote?: boolean;
  loadOptions?: (search: string) => Promise<ProductComboboxOption[]>;
  marketOnly?: boolean;
  excludeMarket?: boolean;
  requireTaxReady?: boolean;
  locationId?: number;
  businessUnitId?: number;
  onChange: (productId: number) => void;
  onSelect?: (product: ProductComboboxOption) => void;
}

type DropdownPosition = { left: number; top: number; width: number };
type TaxEditorState = { product: ProductComboboxOption; category: "STANDARD" | "EXEMPT" | "NON_TAXABLE" | "SPECIAL"; rate: number; reason: string; reference: string };

function labelFor(product: ProductComboboxOption): string {
  const code = product.code ?? product.product_code ?? "";
  const name = product.name ?? product.product_name ?? "";
  return code ? `${code} - ${name}` : name;
}
function taxProfileIncomplete(product: ProductComboboxOption): boolean { return product.tax_category === "REVIEW_REQUIRED"; }
function getScrollableAncestors(element: HTMLElement): HTMLElement[] {
  const ancestors: HTMLElement[] = [];
  let parent = element.parentElement;
  while (parent) {
    const style = window.getComputedStyle(parent);
    const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
    if (/(auto|scroll|overlay)/.test(overflow)) ancestors.push(parent);
    parent = parent.parentElement;
  }
  return ancestors;
}
async function loadRemoteProducts(search: string, marketOnly: boolean, excludeMarket: boolean, catalogType?: "CATERING" | "HOTEL", locationId?: number, businessUnitId?: number): Promise<ProductComboboxOption[]> {
  try {
    const lookup = await productApi.lookup(search, 30, marketOnly, excludeMarket, catalogType, locationId, businessUnitId);
    if (Array.isArray(lookup.data) && lookup.data.length > 0) return lookup.data;
  } catch {
    // Fall through to canonical pagination endpoint.
  }
  const list = await productApi.list({ page: 1, page_size: 30, catalog_type: catalogType, item_type: "BUY", search, active_only: true, market_only: marketOnly, exclude_market: excludeMarket, ...(locationId ? { location_id: locationId } : {}), ...(businessUnitId ? { business_unit_id: businessUnitId } : {}) });
  const payload = list.data;
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.items) ? payload.items : [];
}

export default function ProductCombobox({ catalogType, value, products = [], disabled, placeholder = "Type product code or name...", remote = false, marketOnly = false, excludeMarket = false, requireTaxReady = false, locationId, businessUnitId, loadOptions, onChange, onSelect }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const requestIdRef = useRef(0);
  const positionRef = useRef<DropdownPosition | null>(null);
  const positionFrameRef = useRef<number | null>(null);
  const { hasPermission, isSuperuser } = useAuthorization();
  const canManageTax = hasPermission("products.manage");
  const canQuickCreate = hasPermission("products.quick_create") || isSuperuser();
  const [lookupRevision, setLookupRevision] = useState(0);
  const knownProducts = useRef(new Map<number, ProductComboboxOption>());
  const [remoteProducts, setRemoteProducts] = useState<ProductComboboxOption[]>([]);
  const [taxOverrides, setTaxOverrides] = useState<Record<number, ProductComboboxOption>>({});
  const [taxEditor, setTaxEditor] = useState<TaxEditorState | null>(null);
  const [taxSaving, setTaxSaving] = useState(false);
  const [taxError, setTaxError] = useState("");
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState("");
  const [quickForm, setQuickForm] = useState({
    name: "",
    group_code: "",
    subgroup_code: "",
    uom: "Pcs",
    inventory_treatment: "REVIEW_REQUIRED",
    inventory_account_id: null as number | null,
    purchase_account_id: null as number | null,
    asset_account_id: null as number | null,
  });
  const quickGroups = useQuery({
    queryKey: ["product-quick-classification", catalogType],
    queryFn: async () => (await productApi.classificationMaster("BUY", catalogType)).data,
    enabled: quickOpen,
  });
  const quickAccounts = useQuery({
    queryKey: ["product-quick-accounts"],
    queryFn: () => getAllAccountLookup({ is_active: true, is_posting: true }),
    enabled: quickOpen,
  });
  const quickGroup = (quickGroups.data ?? []).find((group) => group.code === quickForm.group_code);
  const quickSubgroup = (quickGroup?.subgroups ?? []).find((sub) => sub.code === quickForm.subgroup_code);
  const quickPolicy = useQuery({
    queryKey: ["product-quick-policy", quickForm.subgroup_code],
    queryFn: async () => (await productApi.categoryPolicy({
      subgroup_name: quickSubgroup?.name ?? "",
      group_name: quickGroup?.name,
      catalog_type: catalogType,
    })).data,
    enabled: quickOpen && Boolean(quickForm.subgroup_code),
  });
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [position, setPosition] = useState<DropdownPosition | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const withTaxOverride = useCallback((product: ProductComboboxOption) => ({ ...product, ...(taxOverrides[product.id] ?? {}) }), [taxOverrides]);
  const options = useMemo(() => (remote ? remoteProducts : products).filter(product => !catalogType || product.catalog_type === catalogType).map(withTaxOverride), [remote, remoteProducts, products, withTaxOverride, catalogType]);
  const selected = useMemo(() => {
    const product = [...products, ...remoteProducts].find(product => product.id === value) ?? knownProducts.current.get(value ?? 0);
    return product ? withTaxOverride(product) : undefined;
  }, [products, remoteProducts, withTaxOverride, value]);
  const selectedLabel = selected ? labelFor(selected) : "";
  const [query, setQuery] = useState(selectedLabel);

  const updatePosition = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const rect = input.getBoundingClientRect();
    const next = { left: rect.left, top: rect.bottom + 4, width: rect.width };
    const previous = positionRef.current;
    if (previous && previous.left === next.left && previous.top === next.top && previous.width === next.width) return;
    positionRef.current = next;
    setPosition(next);
  }, []);

  const schedulePositionUpdate = useCallback(() => {
    if (positionFrameRef.current !== null) return;
    positionFrameRef.current = window.requestAnimationFrame(() => {
      positionFrameRef.current = null;
      updatePosition();
    });
  }, [updatePosition]);

  useEffect(() => () => {
    if (positionFrameRef.current !== null) window.cancelAnimationFrame(positionFrameRef.current);
  }, []);

  useEffect(() => { setQuery(selectedLabel); }, [selectedLabel]);
  useEffect(() => {
    const refresh = () => setLookupRevision(revision => revision + 1);
    const unsubscribe = subscribeMasterDataChange(kind => { if (kind === "products") refresh(); });
    window.addEventListener("focus", refresh);
    return () => { unsubscribe(); window.removeEventListener("focus", refresh); };
  }, []);

  useEffect(() => {
    if (!remote || disabled || !open) return;
    const raw = query.trim();

    const requestId = ++requestIdRef.current;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setLoadError(false);
      try {
        const search = value && raw === selectedLabel ? "" : raw;
        const rows = loadOptions ? await loadOptions(search) : await loadRemoteProducts(search, marketOnly, excludeMarket, catalogType, locationId, businessUnitId);
        if (!cancelled && requestId === requestIdRef.current) {
          rows.forEach(row => knownProducts.current.set(row.id, row));
          setRemoteProducts(rows);
        }
      } catch {
        if (!cancelled && requestId === requestIdRef.current) { setRemoteProducts([]); setLoadError(true); }
      } finally {
        if (!cancelled && requestId === requestIdRef.current) setLoading(false);
      }
    }, raw ? 250 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [remote, disabled, open, query, value, selectedLabel, marketOnly, excludeMarket, catalogType, locationId, businessUnitId, loadOptions, lookupRevision]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onResize = () => schedulePositionUpdate();
    const onScroll = () => schedulePositionUpdate();
    const input = inputRef.current;
    const scrollAncestors = input ? getScrollableAncestors(input) : [];
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, { passive: true });
    scrollAncestors.forEach((ancestor) => ancestor.addEventListener("scroll", onScroll, { passive: true }));
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll);
      scrollAncestors.forEach((ancestor) => ancestor.removeEventListener("scroll", onScroll));
    };
  }, [open, updatePosition, schedulePositionUpdate]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !dropdownRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const visibleOptions = useMemo(() => {
    const search = value && query.trim() === selectedLabel ? "" : query.trim().toLowerCase();
    const matching = remote || !search ? options : options.filter(product => `${labelFor(product)} ${product.description ?? ""}`.toLowerCase().includes(search));
    return matching.slice(0, 30);
  }, [options, remote, query, value, selectedLabel]);
  useEffect(() => {
    if (!open || visibleOptions.length === 0) { setActiveIndex(-1); return; }
    setActiveIndex((current) => current >= 0 && current < visibleOptions.length ? current : 0);
  }, [open, visibleOptions]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); setActiveIndex(-1); setQuery(selectedLabel); } };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, selectedLabel]);
  const scrollOptionIntoView = useCallback((index: number) => { if (index >= 0) optionRefs.current[index]?.scrollIntoView({ block: "nearest" }); }, []);

  const openTaxEditor = useCallback((product: ProductComboboxOption) => {
    const currentCategory = product.tax_category && product.tax_category !== "REVIEW_REQUIRED" ? product.tax_category : "STANDARD";
    setTaxError("");
    setTaxEditor({ product, category: currentCategory as TaxEditorState["category"], rate: Number(product.tax_rate || 0), reason: "", reference: "" });
  }, []);
  const selectProduct = useCallback((product: ProductComboboxOption) => {
    if (requireTaxReady && taxProfileIncomplete(product)) {
      setOpen(false); setActiveIndex(-1);
      if (canManageTax) { openTaxEditor(product); return; }
      toast.error("This item's PPN profile must be completed by an authorized Item Master user before it can be used.");
      return;
    }
    onChange(product.id); onSelect?.(product); setQuery(labelFor(product)); setOpen(false); setActiveIndex(-1);
  }, [onChange, onSelect, requireTaxReady, canManageTax, openTaxEditor]);
  const saveTaxProfile = useCallback(async () => {
    if (!taxEditor) return;
    const taxable = taxEditor.category === "STANDARD" || taxEditor.category === "SPECIAL";
    if (taxable && (!Number.isFinite(taxEditor.rate) || taxEditor.rate <= 0)) { setTaxError("PPN rate must be greater than zero."); return; }
    setTaxSaving(true); setTaxError("");
    try {
      const response = await productApi.updateTaxProfile(taxEditor.product.id, { tax_category: taxEditor.category, is_taxable: taxable, tax_rate: taxable ? taxEditor.rate : 0, tax_reason: taxEditor.reason.trim() || null, tax_reference: taxEditor.reference.trim() || null });
      const patch = (response.data ?? {}) as Partial<ProductComboboxOption>;
      const updated = { ...taxEditor.product, ...patch, tax_category: patch.tax_category ?? taxEditor.category, is_taxable: patch.is_taxable !== undefined ? Boolean(patch.is_taxable) : taxable, tax_rate: Number(patch.tax_rate ?? (taxable ? taxEditor.rate : 0)) } as ProductComboboxOption;
      setTaxOverrides((current) => ({ ...current, [updated.id]: updated }));
      setRemoteProducts((current) => current.map((product) => product.id === updated.id ? { ...product, ...updated } : product));
      onChange(updated.id); onSelect?.(updated); setQuery(labelFor(updated)); setTaxEditor(null); setOpen(false); setActiveIndex(-1);
    } catch { setTaxError("Tax profile could not be saved. Check your permission and try again."); }
    finally { setTaxSaving(false); }
  }, [taxEditor, onChange, onSelect]);
  const moveActive = (direction: 1 | -1) => {
    if (visibleOptions.length === 0) return;
    setOpen(true);
    const next = activeIndex < 0 ? (direction === 1 ? 0 : visibleOptions.length - 1) : (activeIndex + direction + visibleOptions.length) % visibleOptions.length;
    setActiveIndex(next);
    scrollOptionIntoView(next);
  };

  useEffect(() => {
    const policy = quickPolicy.data;
    if (!quickOpen || !policy) return;
    setQuickForm((current) => {
      const suggested = policy.suggested_treatment && policy.suggested_treatment !== "REVIEW_REQUIRED"
        ? policy.suggested_treatment
        : current.inventory_treatment;
      const treatment = current.inventory_treatment === "REVIEW_REQUIRED" ? suggested : current.inventory_treatment;
      return {
        ...current,
        inventory_treatment: treatment,
        purchase_account_id:
          current.purchase_account_id ??
          (treatment === "FIXED_ASSET" ? null : policy.suggested_expense_account?.id ?? null),
        inventory_account_id:
          current.inventory_account_id ??
          (["STOCK", "PER_RECEIPT"].includes(treatment)
            ? policy.suggested_inventory_account?.id ?? null
            : null),
        asset_account_id:
          current.asset_account_id ??
          (treatment === "FIXED_ASSET" ? policy.suggested_asset_account?.id ?? null : null),
      };
    });
  }, [quickOpen, quickPolicy.data]);

  const quickInventoryAccounts = (quickAccounts.data ?? []).filter((account) =>
    account.account_type === "ASSET" && account.normal_balance === "DEBIT" &&
    (account.account_code.startsWith("100-300-") || account.account_code === "100-900-100"));
  const quickExpenseAccounts = (quickAccounts.data ?? []).filter((account) =>
    (account.account_type === "EXPENSE" && account.normal_balance === "DEBIT") ||
    (account.account_type === "ASSET" && account.normal_balance === "DEBIT" &&
      account.account_code.startsWith("100-900-")));
  const quickAssetAccounts = (quickAccounts.data ?? []).filter((account) =>
    account.account_type === "ASSET" && account.normal_balance === "DEBIT" &&
    account.account_code.startsWith("100-600-"));
  const startQuickCreate = () => {
    setQuickForm({
      name: query.trim(), group_code: "", subgroup_code: "", uom: "Pcs",
      inventory_treatment: "REVIEW_REQUIRED", inventory_account_id: null, purchase_account_id: null,
      asset_account_id: null,
    });
    setQuickError("");
    setOpen(false);
    setQuickOpen(true);
  };
  const saveQuickItem = async () => {
    const name = quickForm.name.trim();
    if (name.length < 2) { setQuickError("Enter the item name."); return; }
    if (!quickForm.group_code) { setQuickError("Choose a group."); return; }
    if (!quickForm.subgroup_code) { setQuickError("Choose a subgroup."); return; }
    if (!quickForm.uom.trim()) { setQuickError("Choose a unit of measure."); return; }
    if (quickForm.inventory_treatment === "STOCK" && !quickForm.inventory_account_id) {
      setQuickError("Stock items need an Inventory Asset COA."); return;
    }
    if (quickForm.inventory_treatment === "DIRECT_USE" && !quickForm.purchase_account_id) {
      setQuickError("Direct Use items need an Expense COA."); return;
    }
    if (quickForm.inventory_treatment === "PER_RECEIPT" && (!quickForm.inventory_account_id || !quickForm.purchase_account_id)) {
      setQuickError("Per-receipt items need both Inventory Asset and Expense mappings."); return;
    }
    if (quickForm.inventory_treatment === "FIXED_ASSET" && !quickForm.asset_account_id) {
      setQuickError("Fixed asset items need a Fixed Asset COA."); return;
    }
    setQuickSaving(true); setQuickError("");
    try {
      const response = await productApi.quickCreate({
        name,
        group_code: quickForm.group_code,
        subgroup_code: quickForm.subgroup_code,
        uom: quickForm.uom.trim(),
        usage_uom: quickForm.uom.trim(),
        catalog_type: catalogType,
        inventory_treatment: quickForm.inventory_treatment as any,
        inventory_account_id: quickForm.inventory_account_id,
        purchase_account_id: quickForm.purchase_account_id,
        asset_account_id: quickForm.asset_account_id,
      });
      const created = response.data;
      const option: ProductComboboxOption = {
        id: created.id, code: created.code, name: created.name, uom: created.uom,
        usage_uom: created.usage_uom, inventory_treatment: created.inventory_treatment,
        purchase_account_id: created.purchase_account_id, inventory_account_id: created.inventory_account_id,
        tax_category: created.tax_category, is_taxable: created.is_taxable, tax_rate: created.tax_rate,
        catalog_type: created.catalog_type, reference_cost: 0,
      };
      knownProducts.current.set(option.id, option);
      setRemoteProducts((current) => [option, ...current]);
      onChange(option.id); onSelect?.(option);
      setQuery(labelFor(option)); setQuickOpen(false); setOpen(false);
      toast.success(`${created.code} — ${created.name} created`);
    } catch (error: any) {
      setQuickError(error?.response?.data?.detail ?? "Item could not be created.");
    } finally {
      setQuickSaving(false);
    }
  };

  const dropdown = open && !disabled && position && typeof document !== "undefined" ? createPortal(
    <div ref={dropdownRef} role="listbox" className="pointer-events-auto fixed z-[10000] max-h-72 overflow-y-auto overscroll-auto rounded-md border border-slate-200 bg-white shadow-xl" style={{ left: position.left, top: position.top, width: position.width }}>
      {loading && visibleOptions.length === 0 ? <div className="px-3 py-2 text-xs text-slate-500">Loading items...</div> : loadError ? <div className="px-3 py-2 text-xs text-red-600">Unable to load items. Please try again.</div> : visibleOptions.length === 0 ? <div className="px-3 py-2 text-xs text-slate-500">No matching items.{canQuickCreate && query.trim().length >= 2 && <button type="button" className="mt-2 block w-full rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-left text-[13px] font-medium text-emerald-800 hover:bg-emerald-100" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); startQuickCreate(); }} onClick={(event) => { event.preventDefault(); event.stopPropagation(); startQuickCreate(); }}>+ Create “{query.trim()}” as a new item</button>}</div> : visibleOptions.map((product, index) => {
        const taxIncomplete = requireTaxReady && taxProfileIncomplete(product);
        return <button key={product.id} ref={(element) => { optionRefs.current[index] = element; }} type="button" role="option" aria-selected={index === activeIndex} className={`pointer-events-auto block w-full cursor-pointer border-b border-slate-100 px-3.5 py-2.5 text-left last:border-b-0 focus:outline-none ${taxIncomplete ? "bg-amber-50 text-slate-700 hover:bg-amber-100" : index === activeIndex ? "bg-emerald-50" : "hover:bg-emerald-50"}`} onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); selectProduct(product); }} onClick={(event) => { event.preventDefault(); event.stopPropagation(); selectProduct(product); }}>
          <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-slate-800"><span>{labelFor(product)}</span>{taxIncomplete && <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">{canManageTax ? "Set PPN" : "Needs PPN"}</span>}</div>
        </button>;
      })}
    </div>, document.body) : null;

  const quickCreateModal = <Dialog open={quickOpen} onOpenChange={(next) => { if (!next && !quickSaving) setQuickOpen(false); }}>
    {quickOpen && <DialogContent className="max-w-lg p-4">
      <div className="mb-3">
        <div className="text-sm font-semibold text-slate-900">Quick create item</div>
        <div className="mt-1 text-xs text-slate-500">A restricted Item Master record. Tax profile, selling price and opening stock stay untouched.</div>
      </div>
      <div className="space-y-3">
        <label className="block text-xs font-medium text-slate-700">Item name
          <input className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={quickForm.name} onChange={(event) => setQuickForm((current) => ({ ...current, name: event.target.value }))} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs font-medium text-slate-700">Group
            <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.group_code} onChange={(event) => setQuickForm((current) => ({ ...current, group_code: event.target.value, subgroup_code: "" }))}>
              <option value="">Choose group</option>
              {(quickGroups.data ?? []).map((group) => <option key={group.code} value={group.code}>{group.name}</option>)}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700">Subgroup
            <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.subgroup_code} onChange={(event) => setQuickForm((current) => ({ ...current, subgroup_code: event.target.value, inventory_treatment: "REVIEW_REQUIRED", inventory_account_id: null, purchase_account_id: null, asset_account_id: null }))} disabled={!quickGroup}>
              <option value="">Choose subgroup</option>
              {(quickGroup?.subgroups ?? []).map((sub) => <option key={sub.code} value={sub.code}>{sub.name}</option>)}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs font-medium text-slate-700">Unit / UOM
            <input className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={quickForm.uom} onChange={(event) => setQuickForm((current) => ({ ...current, uom: event.target.value }))} />
          </label>
          <label className="block text-xs font-medium text-slate-700">Treatment
            <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.inventory_treatment} onChange={(event) => setQuickForm((current) => {
              const treatment = event.target.value;
              const policy = quickPolicy.data;
              return {
                ...current,
                inventory_treatment: treatment,
                inventory_account_id: ["STOCK", "PER_RECEIPT"].includes(treatment)
                  ? current.inventory_account_id ?? policy?.suggested_inventory_account?.id ?? null
                  : current.inventory_account_id,
                purchase_account_id: ["DIRECT_USE", "PER_RECEIPT"].includes(treatment)
                  ? current.purchase_account_id ?? policy?.suggested_expense_account?.id ?? null
                  : current.purchase_account_id,
                asset_account_id: treatment === "FIXED_ASSET"
                  ? current.asset_account_id ?? policy?.suggested_asset_account?.id ?? null
                  : current.asset_account_id,
              };
            })}>
              <option value="REVIEW_REQUIRED">Review Required</option>
              <option value="DIRECT_USE">Direct Use</option>
              <option value="STOCK">Stock / Warehouse</option>
              <option value="PER_RECEIPT">Per receipt (choose each time)</option>
              <option value="FIXED_ASSET">Fixed Asset</option>
            </select>
          </label>
        </div>
        {(quickForm.inventory_treatment === "STOCK" || quickForm.inventory_treatment === "PER_RECEIPT") && <label className="block text-xs font-medium text-slate-700">Inventory Asset COA
          <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.inventory_account_id ?? ""} onChange={(event) => setQuickForm((current) => ({ ...current, inventory_account_id: Number(event.target.value) || null }))}>
            <option value="">Choose inventory account</option>
            {quickInventoryAccounts.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}
          </select>
        </label>}
        {(quickForm.inventory_treatment === "DIRECT_USE" || quickForm.inventory_treatment === "PER_RECEIPT") && <label className="block text-xs font-medium text-slate-700">Expense / Consumption COA
          <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.purchase_account_id ?? ""} onChange={(event) => setQuickForm((current) => ({ ...current, purchase_account_id: Number(event.target.value) || null }))}>
            <option value="">Choose expense account</option>
            {quickExpenseAccounts.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}
          </select>
        </label>}
        {quickForm.inventory_treatment === "FIXED_ASSET" && <label className="block text-xs font-medium text-slate-700">Fixed Asset COA
          <select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 text-sm" value={quickForm.asset_account_id ?? ""} onChange={(event) => setQuickForm((current) => ({ ...current, asset_account_id: Number(event.target.value) || null }))}>
            <option value="">Choose fixed asset account</option>
            {quickAssetAccounts.map((account) => <option key={account.id} value={account.id}>{account.account_code} — {account.account_name}</option>)}
          </select>
        </label>}
        {quickPolicy.data?.note && <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] leading-4 text-blue-900">{quickPolicy.data.note}</div>}
        {quickError && <div className="text-xs font-medium text-red-600" role="alert">{quickError}</div>}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="h-9 rounded-md border border-slate-300 px-4 text-sm" disabled={quickSaving} onClick={() => setQuickOpen(false)}>Cancel</button>
        <button type="button" className="h-9 rounded-md bg-emerald-600 px-4 text-sm font-medium text-white disabled:opacity-60" disabled={quickSaving} onClick={() => void saveQuickItem()}>{quickSaving ? "Creating..." : "Create item"}</button>
      </div>
    </DialogContent>}
  </Dialog>;

  const taxEditorModal = <Dialog open={Boolean(taxEditor)} onOpenChange={(openState) => { if (!openState && !taxSaving) setTaxEditor(null); }}>
    {taxEditor && <DialogContent className="max-w-md p-4">
      <div className="mb-3"><div className="text-sm font-semibold text-slate-900">Set PPN · {labelFor(taxEditor.product)}</div><div className="mt-1 text-xs text-slate-500">Update the item tax profile without leaving this transaction.</div></div>
      <div className="space-y-3">
        <label className="block text-xs font-medium text-slate-700">Tax Treatment<select className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={taxEditor.category} onChange={(event) => setTaxEditor((current) => current ? { ...current, category: event.target.value as TaxEditorState["category"] } : current)}><option value="STANDARD">Standard PPN</option><option value="SPECIAL">Special PPN</option><option value="NON_TAXABLE">Non VAT</option><option value="EXEMPT">Exempt</option></select></label>
        {(taxEditor.category === "STANDARD" || taxEditor.category === "SPECIAL") && <label className="block text-xs font-medium text-slate-700">PPN Rate (%)<input type="number" min="0.01" max="100" step="0.01" className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={taxEditor.rate} onChange={(event) => setTaxEditor((current) => current ? { ...current, rate: Number(event.target.value) } : current)} /></label>}
        <label className="block text-xs font-medium text-slate-700">Tax Reason / Notes<input className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={taxEditor.reason} onChange={(event) => setTaxEditor((current) => current ? { ...current, reason: event.target.value } : current)} /></label>
        <label className="block text-xs font-medium text-slate-700">Tax Reference<input className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm" value={taxEditor.reference} onChange={(event) => setTaxEditor((current) => current ? { ...current, reference: event.target.value } : current)} /></label>
        {taxError && <div className="text-xs font-medium text-red-600" role="alert">{taxError}</div>}
      </div>
      <div className="mt-4 flex justify-end gap-2"><button type="button" className="h-9 rounded-md border border-slate-300 px-4 text-sm" disabled={taxSaving} onClick={() => setTaxEditor(null)}>Cancel</button><button type="button" className="h-9 rounded-md bg-blue-600 px-4 text-sm font-medium text-white disabled:opacity-60" disabled={taxSaving} onClick={() => void saveTaxProfile()}>{taxSaving ? "Saving..." : "Save PPN"}</button></div>
    </DialogContent>}
  </Dialog>;

  return <div ref={rootRef} className="relative"><input ref={inputRef} type="text" value={query} disabled={disabled} placeholder={placeholder} autoComplete="off" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-autocomplete="list" data-form-control data-form-density="compact" className={`${FORM_UI.controlBase} ${FORM_UI.density.compact.control}`} onFocus={() => { updatePosition(); setOpen(true); }} onChange={(event) => { const next = event.target.value; setQuery(next); updatePosition(); setOpen(true); setActiveIndex(0); if (!next.trim() && value) onChange(0); }} onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); moveActive(1); return; } if (event.key === "ArrowUp") { event.preventDefault(); moveActive(-1); return; } if (event.key === "Home" && open && visibleOptions.length > 0) { event.preventDefault(); setActiveIndex(0); scrollOptionIntoView(0); return; } if (event.key === "End" && open && visibleOptions.length > 0) { event.preventDefault(); const endIndex = visibleOptions.length - 1; setActiveIndex(endIndex); scrollOptionIntoView(endIndex); return; } if (event.key === "Enter" && open && activeIndex >= 0 && visibleOptions[activeIndex]) { event.preventDefault(); selectProduct(visibleOptions[activeIndex]); return; } }} />{dropdown}{taxEditorModal}{quickCreateModal}</div>;
}
