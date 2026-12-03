import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import api from "@/api/client";
import type { ProductComboboxOption } from "@/components/form/ProductCombobox";
import SearchableSelect from "@/components/form/SearchableSelect";
import Button from "@/components/ui/Button";
import useAuthorization from "@/hooks/useAuthorization";
import InvoiceProductForm, { type PurchaseCatalog } from "@/modules/master/products/components/InvoiceProductForm";
import Dialog, {
  DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/Dialog";
import { filterBusinessUnits, listDepartments, listLocations } from "@/modules/admin/organization/api";
import { useSuppliers } from "@/modules/master/suppliers/hooks/useSuppliers";
import { useWarehouses } from "@/modules/master/warehouses/hooks/useWarehouses";
import { getAllAccountLookup } from "@/modules/master/chart-of-accounts/api";
import { readPurchasingError } from "../../fieldErrors";
import { PURCHASING_FIELD } from "../../components/purchasingFields";
import { destinationError, destinationFor, type LineRouting } from "../destination";
import ReceivingDestinationField from "./ReceivingDestinationField";
import PhotoItemMatchPicker from "./PhotoItemMatchPicker";
import { receivingPhotoImportPath as path, usePhotoItemMatches } from "../hooks/useReceivingPhotoImport";

const documentTypes = {
  RECEIVING_REPORT: "Receiving Report",
  SUPPLIER_INVOICE: "Supplier invoice",
  PURCHASE_RECEIPT: "Purchase receipt / Bukti Pembelian",
  PURCHASE_ORDER: "Purchase order",
  DELIVERY_NOTE: "Delivery note",
  OTHER: "Other purchasing document",
} as const;
type DocumentType = keyof typeof documentTypes;
type TaxStatus = "PRINTED" | "NOT_SHOWN" | "UNREADABLE" | "UNKNOWN";
type DocumentTax = { status: TaxStatus; amount: string | null; included_in_total: boolean | null };

type Extraction = {
  document_type?: DocumentType | "UNKNOWN";
  tax?: DocumentTax;
  supplier_name: string | null;
  document_number?: string | null;
  document_date?: string | null;
  header_delivery_date?: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  invoice_total: string | null;
  purchase_order_number: string | null;
  delivery_note_number: string | null;
  warnings: string[];
  lines: {
    page: number;
    description: string | null;
    item_code: string | null;
    unit: string | null;
    unit_cost: string | null;
    line_total: string | null;
    quantities: { delivery_date: string | null; quantity: string | null }[];
  }[];
};

type Job = {
  id: string;
  status: "UPLOADING" | "QUEUED" | "PROCESSING" | "READY" | "SAVED" | "FAILED";
  extraction: Extraction | null;
  error_message: string | null;
  receipt_ids: number[];
  uploaded_pages?: number[];
};

type ReviewLine = LineRouting & {
  id: string;
  page: number;
  source: string;
  printedName: string;
  sourceLine?: number;
  unit: string;
  quantity: string;
  cost: string;
  product?: ProductComboboxOption;
  matchOverride?: boolean;
  expenseAccount?: number | null;
};

const emptyLine: Omit<ReviewLine, "id"> = { page: 0, source: "", printedName: "", unit: "", quantity: "", cost: "" };
const options = (rows: { id: number; name: string; code?: string }[]) =>
  rows.map(row => ({ id: row.id, label: row.code ? `${row.code} · ${row.name}` : row.name, keywords: [row.name] }));
const money = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });

function TaxEvidenceFields({ tax, onChange }: { tax: DocumentTax; onChange: (tax: DocumentTax) => void }) {
  return <div className="space-y-2 rounded border border-slate-200 p-3 sm:col-span-2">
    <label className="block text-xs">Document tax
      <select className={PURCHASING_FIELD} value={tax.status} onChange={event => onChange({
        status: event.target.value as TaxStatus, amount: null, included_in_total: null,
      })}>
        <option value="NOT_SHOWN">Tax not shown</option>
        <option value="UNREADABLE">Tax unreadable</option>
        <option value="UNKNOWN">Tax unconfirmed</option>
        <option value="PRINTED">Tax amount printed</option>
      </select>
    </label>
    {tax.status === "PRINTED" && <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-xs">Printed tax amount
        <input className={PURCHASING_FIELD} type="number" min="0" step="0.01" required
          value={tax.amount ?? ""} onChange={event => onChange({ ...tax, amount: event.target.value || null })} />
      </label>
      <label className="text-xs">Tax in printed total
        <select className={PURCHASING_FIELD} value={tax.included_in_total === null ? "" : String(tax.included_in_total)}
          onChange={event => onChange({ ...tax, included_in_total: event.target.value ? event.target.value === "true" : null })}>
          <option value="">Unconfirmed</option>
          <option value="true">Included</option>
          <option value="false">Separate</option>
        </select>
      </label>
    </div>}
    <p className="text-xs text-slate-600">Finance confirms tax in AP. Drafts use the reviewed item amounts.</p>
  </div>;
}

function PhotoPreview({ file }: { file?: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file) return;
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);

  return file && url ? <a href={url} target="_blank" rel="noreferrer">
    <img className="mx-auto max-h-[65vh] w-full rounded border bg-white object-contain" src={url} alt={file.name} />
  </a> : null;
}

function ReceivingPhotoReview({ job, files, onSaved, onSaving }: {
  job: Job; files: File[]; onSaved: (job: Job) => void; onSaving: (pending: boolean) => void;
}) {
  const extracted = job.extraction!;
  const queryClient = useQueryClient();
  const [documentType, setDocumentType] = useState<DocumentType | "">(
    extracted.document_type && extracted.document_type !== "UNKNOWN"
      ? extracted.document_type : extracted.invoice_number ? "SUPPLIER_INVOICE" : "",
  );
  const isReport = documentType === "RECEIVING_REPORT";
  const isInvoice = documentType === "SUPPLIER_INVOICE";
  const [documentNumber, setDocumentNumber] = useState(extracted.document_number ?? "");
  const [documentDate, setDocumentDate] = useState(extracted.document_date ?? "");
  const [receivingDate, setReceivingDate] = useState(() => {
    if (extracted.header_delivery_date) return extracted.header_delivery_date;
    if (extracted.document_type === "PURCHASE_ORDER") return "";
    const dates = new Set(extracted.lines.flatMap(line =>
      line.quantities.flatMap(entry => entry.delivery_date ? [entry.delivery_date] : [])));
    if (dates.size === 1) return [...dates][0];
    if (dates.size > 1 || extracted.document_type === "RECEIVING_REPORT") return "";
    return extracted.document_date ?? extracted.invoice_date ?? "";
  });
  const [tax, setTax] = useState<DocumentTax>(extracted.tax ?? { status: "UNKNOWN", amount: null, included_in_total: null });
  const { isSuperuser } = useAuthorization();
  const [newItem, setNewItem] = useState<ReviewLine>();
  const [catalog, setCatalog] = useState<PurchaseCatalog | "">("");
  const [invoiceNumber, setInvoiceNumber] = useState(extracted.invoice_number ?? "");
  const [invoiceDate, setInvoiceDate] = useState(extracted.invoice_date ?? "");
  const [printedTotal, setPrintedTotal] = useState(extracted.invoice_total ?? "");
  const [poNumber, setPoNumber] = useState(extracted.purchase_order_number ?? "");
  const [doNumber, setDoNumber] = useState(extracted.delivery_note_number ?? "");
  const [supplierSearch, setSupplierSearch] = useState(extracted.supplier_name ?? "");
  const [supplier, setSupplier] = useState<number>();
  const [unit, setUnit] = useState<number>();
  const [location, setLocation] = useState<number>();
  const [department, setDepartment] = useState<number>();
  const [warehouse, setWarehouse] = useState<number>();
  const [currentPhoto, setCurrentPhoto] = useState(0);
  const [error, setError] = useState("");
  const [sourceLines, setLines] = useState<ReviewLine[]>(() => extracted.lines.flatMap((line, index) =>
    (line.quantities.length ? line.quantities : [{ delivery_date: null, quantity: null }]).map((entry, column) => ({
      id: `${index}-${column}`,
      page: line.page,
      printedName: line.description ?? "",
      sourceLine: index,
      source: [line.description, line.item_code].filter(Boolean).join(" · "),
      unit: line.unit ?? "",
      quantity: entry.quantity ?? "",
      cost: line.unit_cost ?? "",
    })),
  ));
  const itemMatches = usePhotoItemMatches(job.id, catalog);
  const matchFor = (line: ReviewLine) => line.sourceLine === undefined ? undefined : itemMatches.data?.[line.sourceLine];
  const lines = sourceLines.map(line => {
    const product = line.matchOverride ? undefined : matchFor(line)?.product;
    return product ? { ...line, product, inventory_treatment: product.inventory_treatment,
      expenseAccount: line.expenseAccount === undefined ? product.purchase_account_id : line.expenseAccount } : line;
  });
  function changeCatalog(value: PurchaseCatalog | "") {
    if (value === catalog) return;
    setCatalog(value);
    setLines(rows => rows.map(row => ({ ...row, product: undefined, matchOverride: false,
      inventory_treatment: undefined, destination_type: null, destination_override_reason: null, expenseAccount: undefined })));
  }

  const mismatches = extracted.lines.filter(line => {
    if (!line.line_total || !line.unit_cost || !line.quantities.length || line.quantities.some(cell => !cell.quantity)) return false;
    const quantity = line.quantities.reduce((total, cell) => total + Number(cell.quantity), 0);
    return Math.abs(quantity * Number(line.unit_cost) - Number(line.line_total)) >= 0.01;
  });
  const suppliers = useSuppliers(supplierSearch.trim(), 50);
  const units = useQuery({ queryKey: ["business-units", "receiving-photo"], queryFn: () => filterBusinessUnits({ is_active: true }) });
  const locations = useQuery({
    queryKey: ["locations", "receiving-photo", unit],
    queryFn: () => listLocations({ business_unit_id: unit, is_active: true, assigned_only: true }),
    enabled: Boolean(unit),
  });
  const departments = useQuery({
    queryKey: ["departments", "receiving-photo", unit, location],
    queryFn: () => listDepartments({ business_unit_id: unit, location_id: location, is_active: true }),
    enabled: Boolean(location),
  });
  const { data: warehouses = [] } = useWarehouses();
  const needsWarehouse = lines.some(line => destinationFor(line) === "WAREHOUSE");
  const needsExpenses = lines.some(line => destinationFor(line) === "DIRECT_USE" && line.inventory_treatment !== "FIXED_ASSET");
  const expenses = useQuery({
    queryKey: ["receiving-expense-accounts"],
    queryFn: () => getAllAccountLookup({ account_type: "EXPENSE", is_active: true, is_posting: true }),
    enabled: needsExpenses,
  });
  const save = useMutation({
    mutationFn: async (payload: unknown) => (await api.post<Job>(`${path}/${job.id}/drafts`, payload)).data,
    onMutate: () => onSaving(true),
    onSuccess: onSaved,
    onSettled: () => onSaving(false),
    onError: (failure) => {
      const { message, fields } = readPurchasingError(failure);
      setError(Object.values(fields)[0] || message);
    },
  });

  const patch = (id: string, value: Partial<ReviewLine>) =>
    setLines(current => current.map(line => line.id === id ? { ...line, ...value } : line));

  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (save.isPending) return;
    if (!documentType || !catalog) {
      setError("Choose the document type and BUY catalog.");
      return;
    }
    if (!supplier || !unit || !location || !department || (needsWarehouse && !warehouse)) {
      setError("Confirm the supplier, business unit, location, department, and any required warehouse.");
      return;
    }
    if (!receivingDate) {
      setError("Confirm the receiving date for this document.");
      return;
    }
    const invalid = lines.findIndex(line => !line.product || !(Number(line.quantity) > 0)
      || !(Number(line.cost) > 0) || Boolean(destinationError(line)));
    if (!lines.length || invalid >= 0) {
      setError(invalid >= 0 ? `Review the item, quantity, cost and destination on row ${invalid + 1}.` : "Add at least one item.");
      return;
    }
    save.mutate({
      supplier_id: supplier, business_unit_id: unit, location_id: location, department_id: department,
      warehouse_id: needsWarehouse ? warehouse : null,
      document_type: documentType, catalog_type: catalog, document_tax: tax,
      invoice_number: isInvoice ? invoiceNumber || null : null,
      invoice_date: isInvoice ? invoiceDate || null : null,
      invoice_total: isInvoice ? printedTotal || null : null,
      document_number: isInvoice ? null : documentNumber || null,
      document_date: isInvoice ? null : documentDate || null,
      reported_document_total: isInvoice ? null : printedTotal || null,
      purchase_order_number: poNumber || null, delivery_note_number: doNumber || null,
      deliveries: [{
        date: receivingDate,
        items: lines.map(line => ({
          product_id: line.product!.id, quantity: line.quantity, unit_cost: line.cost,
          destination_type: line.destination_type ?? null,
          destination_override_reason: line.destination_override_reason ?? null,
          expense_account_id: destinationFor(line) === "DIRECT_USE" ? line.expenseAccount : null,
        })),
      }],
    });
  }

  function selectProduct(line: ReviewLine, product: ProductComboboxOption) {
    const group = matchFor(line)?.group;
    setLines(current => current.map(row => row.id === line.id
      || (!row.matchOverride && group !== undefined && matchFor(row)?.group === group)
      ? { ...row, product, matchOverride: true, inventory_treatment: product.inventory_treatment,
          destination_type: null, destination_override_reason: null, expenseAccount: product.purchase_account_id }
      : row));
  }

  const reviewedTotal = lines.reduce((sum, line) =>
    sum + Math.round(Number(line.quantity) * Number(line.cost) * 100), 0) / 100;
  const difference = printedTotal ? Math.abs(Math.round((Number(printedTotal) - reviewedTotal) * 100)) / 100 : 0;

  return (
    <form id="receiving-photo-review" onSubmit={submit} className="grid gap-4 xl:grid-cols-[minmax(17rem,1fr)_minmax(0,2fr)]">
      <div className="space-y-2 xl:sticky xl:top-0 xl:self-start">
        <div className="flex flex-wrap gap-1" aria-label="Source photos">
          {files.map((file, index) => <Button key={`${file.name}-${index}`} type="button" size="sm"
            variant={currentPhoto === index ? "primary" : "outline"} onClick={() => setCurrentPhoto(index)}>
            Page {index + 1}
          </Button>)}
        </div>
        <PhotoPreview file={files[currentPhoto]} />
      </div>
      <div className="min-w-0 space-y-3">
        {error && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        {(extracted.warnings.length > 0 || mismatches.length > 0) && (
          <div className="space-y-1 rounded bg-amber-50 p-2 text-sm text-amber-900">
            {extracted.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
            {mismatches.map((line, index) => <p key={index}>Page {line.page}: check the printed total for {line.description || "the unreadable item"}.</p>)}
          </div>
        )}
        <fieldset disabled={save.isPending} className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs">Search supplier master
            <input value={supplierSearch} className={PURCHASING_FIELD}
              onChange={event => { setSupplierSearch(event.target.value); setSupplier(undefined); }} />
          </label>
          <SearchableSelect label="Supplier" value={supplier} options={options(suppliers.data ?? [])} onChange={setSupplier}
            placeholder={suppliers.isLoading ? "Searching suppliers…" : extracted.supplier_name || "Choose supplier"} />
          <SearchableSelect label="Business Unit" value={unit} options={options(units.data ?? [])}
            onChange={value => {
              setUnit(value);
              setLocation(undefined);
              setDepartment(undefined);
              setWarehouse(undefined);
              const name = units.data?.find(row => row.id === value)?.name.toLowerCase() ?? "";
              changeCatalog(name.includes("catering") ? "CATERING" : name.includes("hotel") ? "HOTEL" : "");
            }} />
          <SearchableSelect label="Location" value={location} options={options(locations.data ?? [])}
            onChange={value => { setLocation(value); setDepartment(undefined); setWarehouse(undefined); }} disabled={!unit} />
          <SearchableSelect label="Department" value={department} options={options(departments.data ?? [])}
            onChange={setDepartment} disabled={!location} />
          {needsWarehouse && <SearchableSelect label="Warehouse" value={warehouse}
            options={options(warehouses.filter(row => row.is_active && Number(row.location_id) === location))}
            onChange={setWarehouse} disabled={!location} />}
          <label className="text-xs">Document type
            <select className={PURCHASING_FIELD} value={documentType} required
              onChange={event => setDocumentType(event.target.value as DocumentType | "")}>
              <option value="">Choose document type</option>
              {Object.entries(documentTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="text-xs">BUY catalog
            <select className={PURCHASING_FIELD} value={catalog} required
              onChange={event => changeCatalog(event.target.value as PurchaseCatalog | "")}>
              <option value="">Choose a catalog</option>
              <option value="HOTEL">Hotel Buy Items</option>
              <option value="CATERING">Catering Buy Items</option>
            </select>
          </label>
          <label className="text-xs">Receiving date
            <input type="date" min="2026-01-01" className={PURCHASING_FIELD} value={receivingDate} required
              onChange={event => setReceivingDate(event.target.value)} />
          </label>
          {documentType === "PURCHASE_ORDER" && <p className="self-end pb-2 text-xs text-slate-600">
            Confirm the actual receiving date and quantities against the purchase order.
          </p>}
          {isInvoice ? <>
            <label className="text-xs">Supplier invoice number
              <input className={PURCHASING_FIELD} maxLength={100} value={invoiceNumber} onChange={event => setInvoiceNumber(event.target.value)} />
            </label>
            <label className="text-xs">Invoice date
              <input type="date" className={PURCHASING_FIELD} value={invoiceDate} onChange={event => setInvoiceDate(event.target.value)} />
            </label>
          </> : <>
            <label className="text-xs">Document number
              <input className={PURCHASING_FIELD} maxLength={100} value={documentNumber}
                onChange={event => setDocumentNumber(event.target.value)} />
            </label>
            <label className="text-xs">Document date
              <input type="date" className={PURCHASING_FIELD} value={documentDate}
                onChange={event => setDocumentDate(event.target.value)} />
            </label>
          </>}
          <label className="text-xs">{isReport ? "Printed Receiving Report total" : "Printed document total"}
            <input type="number" min={isInvoice ? "0.01" : "0"} step="0.01" className={PURCHASING_FIELD}
              value={printedTotal} onChange={event => setPrintedTotal(event.target.value)} />
          </label>
          <TaxEvidenceFields tax={tax} onChange={setTax} />
          <label className="text-xs">Supplier PO reference
            <input className={PURCHASING_FIELD} maxLength={100} value={poNumber} onChange={event => setPoNumber(event.target.value)} />
          </label>
          <label className="text-xs">Delivery note reference
            <input className={PURCHASING_FIELD} maxLength={100} value={doNumber} onChange={event => setDoNumber(event.target.value)} />
          </label>
        </fieldset>
        {itemMatches.isLoading && <p role="status" className="text-xs text-slate-600">Checking Item Master…</p>}
        {itemMatches.isError && <Button type="button" variant="outline" onClick={() => void itemMatches.refetch()}>Retry Item Master check</Button>}
        <fieldset disabled={save.isPending} className="min-w-0">
          <div className="overflow-x-auto rounded border">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-100">
                <tr>{["Printed item", "Item master / destination", isReport ? "Qty RR" : "Qty", "Unit cost", ""].map(label => <th scope="col" className="p-2" key={label}>{label}</th>)}</tr>
              </thead>
              <tbody>
                {lines.map((line, index) => (
                  <tr key={line.id} className="border-t align-top">
                    <td className="p-2">
                      {line.source || (line.page ? "Unreadable item" : "Manual row")}
                      {line.unit && <span className="block text-slate-500">{line.unit}</span>}
                      {line.page > 0 && line.page <= files.length && <button type="button" className="text-blue-700 underline" onClick={() => setCurrentPhoto(line.page - 1)}>Page {line.page}</button>}
                    </td>
                    <td className="w-64 p-2">
                      <PhotoItemMatchPicker catalog={catalog} match={matchFor(line)} product={line.product}
                        label={line.source ? `Match ${line.source}` : undefined} canCreate={isSuperuser() && !itemMatches.isFetching && !itemMatches.isError}
                        onClear={() => patch(line.id, { product: undefined, matchOverride: true, inventory_treatment: undefined,
                          destination_type: null, destination_override_reason: null, expenseAccount: undefined })}
                        onSelect={product => selectProduct(line, product)} onCreate={() => setNewItem(line)} />
                      {line.product && <>
                        <span className={line.unit && line.unit.toLowerCase() !== line.product.uom?.toLowerCase() ? "text-amber-800" : "text-slate-500"}>
                          Master unit {line.product.uom || "—"}
                          {line.unit && line.unit.toLowerCase() !== line.product.uom?.toLowerCase() ? " · Verify quantity and unit cost conversion" : ""}
                        </span>
                        <ReceivingDestinationField name={line.product.name ?? `row ${index + 1}`} line={line} onChange={value => patch(line.id, value)} />
                        {destinationFor(line) === "DIRECT_USE" && line.inventory_treatment !== "FIXED_ASSET" && (
                          <select aria-label={`Expense account for row ${index + 1}`} className={PURCHASING_FIELD}
                            value={line.expenseAccount ?? ""} onChange={event => patch(line.id, { expenseAccount: Number(event.target.value) || null })}>
                            <option value="">Item expense mapping</option>
                            {expenses.data?.map(account => <option key={account.id} value={account.id}>{account.account_code} · {account.account_name}</option>)}
                          </select>
                        )}
                      </>}
                    </td>
                    <td className="w-24 p-2"><input aria-label={`Quantity for row ${index + 1}`} type="number" min="0.01" step="0.01"
                      className={PURCHASING_FIELD} value={line.quantity} onChange={event => patch(line.id, { quantity: event.target.value })} /></td>
                    <td className="w-28 p-2"><input aria-label={`Unit cost for row ${index + 1}`} type="number" min="0.0001" step="0.0001"
                      className={PURCHASING_FIELD} value={line.cost} onChange={event => patch(line.id, { cost: event.target.value })} /></td>
                    <td className="p-2"><button type="button" className="text-red-700 hover:underline" aria-label={`Remove row ${index + 1}`}
                      onClick={() => setLines(current => current.filter(row => row.id !== line.id))}>Remove</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button className="mt-2" variant="outline" type="button"
            onClick={() => setLines(current => [...current, { ...emptyLine, id: crypto.randomUUID() }])}>Add Item</Button>
        </fieldset>
        {lines.length > 0 && <div className="space-y-1 text-sm">
          <p className="font-medium">Reviewed item subtotal · Rp {money.format(reviewedTotal)}</p>
          {difference !== 0 && <p className="text-amber-800">Printed total differs from the reviewed item subtotal by Rp {money.format(difference)}.</p>}
        </div>}
      </div>
      {newItem && catalog && <InvoiceProductForm name={newItem.printedName} uom={newItem.unit} catalog={catalog}
        onClose={() => setNewItem(undefined)}
        onCreated={product => {
          selectProduct(newItem, product);
          setNewItem(undefined);
          void queryClient.invalidateQueries({ queryKey: ["photo-item-matches", job.id, catalog] });
        }} />}
    </form>
  );
}

function ItemMasterReview({ job, files, catalog }: { job: Job; files: File[]; catalog: PurchaseCatalog }) {
  const extracted = job.extraction!;
  const queryClient = useQueryClient();
  const itemMatches = usePhotoItemMatches(job.id, catalog);
  const [newItemIndex, setNewItemIndex] = useState<number>();
  const [matched, setMatched] = useState<Record<number, ProductComboboxOption | null>>({});
  const [currentPhoto, setCurrentPhoto] = useState(0);
  const uniqueItems = extracted.lines.flatMap((line, index, all) => {
    const checked = itemMatches.data?.[index];
    if (checked) return checked.group === index ? [{ line, index }] : [];
    const identity = (row: Extraction["lines"][number]) =>
      JSON.stringify([row.item_code?.trim().toLowerCase(), row.description?.trim().toLowerCase(), row.unit?.trim().toLowerCase()]);
    return !line.description || all.findIndex(row => identity(row) === identity(line)) === index ? [{ line, index }] : [];
  });
  const newItem = newItemIndex === undefined ? undefined : extracted.lines[newItemIndex];
  return <div className="grid gap-4 md:grid-cols-2">
    <div className="space-y-2 xl:sticky xl:top-0 xl:self-start">
      <div className="flex flex-wrap gap-1" aria-label="Source photos">
        {files.map((_, index) => <Button key={index} type="button" size="sm"
          variant={currentPhoto === index ? "primary" : "outline"} onClick={() => setCurrentPhoto(index)}>Page {index + 1}</Button>)}
      </div>
      <PhotoPreview file={files[currentPhoto]} />
    </div>
    <div className="min-w-0 space-y-2">
      {extracted.warnings.length > 0 && <div className="rounded bg-amber-50 p-2 text-sm text-amber-900">
        {extracted.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
      </div>}
      <p className="text-sm">Match items already in the {catalog === "HOTEL" ? "Hotel" : "Catering"} catalog. Open the Item Master form for each missing item.</p>
      {itemMatches.isLoading && <p role="status" className="text-xs text-slate-600">Checking Item Master…</p>}
      {itemMatches.isError && <Button type="button" variant="outline" onClick={() => void itemMatches.refetch()}>Retry Item Master check</Button>}
      <ul className="divide-y rounded border">
        {uniqueItems.map(({ line, index }) => <li className="space-y-1 p-2" key={index}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span>{[line.description || "Unreadable item", line.item_code, line.unit].filter(Boolean).join(" · ")}</span>
            {line.page > 0 && line.page <= files.length && <button type="button" className="shrink-0 text-blue-700 underline"
              onClick={() => setCurrentPhoto(line.page - 1)}>Page {line.page}</button>}
          </div>
          <PhotoItemMatchPicker catalog={catalog} match={itemMatches.data?.[index]}
            product={matched[index] === undefined ? itemMatches.data?.[index]?.product : matched[index]}
            label={line.description ? `Search for ${line.description}` : undefined}
            canCreate={!itemMatches.isFetching && !itemMatches.isError}
            onClear={() => setMatched(current => ({ ...current, [index]: null }))}
            onSelect={product => setMatched(current => ({ ...current, [index]: product }))}
            onCreate={() => setNewItemIndex(index)} />
        </li>)}
      </ul>
    </div>
    {newItem && newItemIndex !== undefined && <InvoiceProductForm name={newItem.description ?? ""} uom={newItem.unit ?? ""} catalog={catalog}
      onClose={() => setNewItemIndex(undefined)}
      onCreated={product => {
        setMatched(current => ({ ...current, [newItemIndex]: product }));
        setNewItemIndex(undefined);
        void queryClient.invalidateQueries({ queryKey: ["photo-item-matches", job.id, catalog] });
      }} />}
  </div>;
}

const maxPageBytes = 4 * 1024 * 1024;
const maxDocumentPages = 12;
const maxDocumentBytes = 24 * 1024 * 1024;
const multipart = { headers: { "Content-Type": "multipart/form-data" } };

async function uploadDocumentPhotos(files: File[], onProgress: (message: string) => void): Promise<Job> {
  const size = files.reduce((total, file) => total + file.size, 0);
  if (files.length <= 8 && size <= maxPageBytes) {
    const form = new FormData();
    files.forEach(file => form.append("photos", file));
    return (await api.post<Job>(path, form, multipart)).data;
  }

  const pages: { checksum: string; size: number }[] = [];
  for (const file of files) {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const checksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    pages.push({ checksum, size: file.size });
  }
  if (new Set(pages.map(page => page.checksum)).size < pages.length) {
    throw new Error("The upload contains an identical photo twice.");
  }
  const job = (await api.post<Job>(`${path}/uploads`, { pages })).data;
  if (job.status !== "UPLOADING" && job.status !== "FAILED") return job;

  const received = new Set(job.uploaded_pages);
  for (const [index, file] of files.entries()) {
    const page = index + 1;
    if (received.has(page)) continue;
    onProgress(`Uploading page ${page} of ${files.length}…`);
    const form = new FormData();
    form.append("photo", file);
    await api.post(`${path}/uploads/${job.id}/pages/${page}`, form, multipart);
  }
  return (await api.post<Job>(`${path}/uploads/${job.id}/complete`)).data;
}

export default function ReceivingPhotoImportDialog({ onClose, itemCatalog }: { onClose: () => void; itemCatalog?: PurchaseCatalog }) {
  const [files, setFiles] = useState<File[]>([]);
  const [jobId, setJobId] = useState<string>();
  const [uploadProgress, setUploadProgress] = useState("");
  const [error, setError] = useState("");
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["receiving-photo-import", jobId],
    queryFn: async () => (await api.get<Job>(`${path}/${jobId}`)).data,
    enabled: Boolean(jobId),
    refetchInterval: query => ["QUEUED", "PROCESSING"].includes(query.state.data?.status ?? "") ? 2500 : false,
  });
  const job = status.data;
  const upload = useMutation({
    mutationFn: () => uploadDocumentPhotos(files, setUploadProgress),
    onSuccess: data => {
      queryClient.setQueryData(["receiving-photo-import", data.id], data);
      setJobId(data.id);
    },
    onError: failure => setError(readPurchasingError(failure).message),
  });
  const busy = upload.isPending || job?.status === "QUEUED" || job?.status === "PROCESSING";
  const [saving, setSaving] = useState(false);

  function readPhotos() {
    if (!files.length || files.length > maxDocumentPages || files.some(file => !file.size || file.size > maxPageBytes)
      || files.reduce((size, file) => size + file.size, 0) > maxDocumentBytes) {
      setError("Select 1 to 12 JPEG or PNG photos, up to 4 MB per page and 24 MB total.");
      return;
    }
    setError("");
    setUploadProgress("Preparing document pages…");
    upload.mutate();
  }

  function changeFiles(next: File[]) {
    setFiles(next);
    setJobId(undefined);
    setError("");
  }

  function movePage(index: number, offset: number) {
    const next = [...files];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    changeFiles(next);
  }

  return (
    <Dialog open onOpenChange={value => { if (!value && !saving) onClose(); }}>
      <DialogContent className="max-w-[1450px]">
        <DialogHeader><DialogTitle>{itemCatalog ? "Add Item Master from Photos" : "Upload Historical Receiving Photos"}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-4">
          {(!job || job.status === "FAILED" || busy) && <>
            <label className="block text-sm">Add JPEG or PNG pages of one purchasing document, such as a receipt, purchase order, or Receiving Report. Up to 12 pages, 4 MB per page and 24 MB total.
              <input type="file" accept="image/jpeg,image/png" multiple disabled={busy} className="mt-1 block max-w-full"
                onChange={event => {
                  const added = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  if (added.length) changeFiles([...files, ...added]);
                }} />
            </label>
            <ol className="space-y-1 text-sm text-slate-600">{files.map((file, index) => (
              <li className="flex flex-wrap items-center gap-2" key={`${file.name}-${index}`}>
                <span className="min-w-0 break-all">Page {index + 1} · {file.name}</span>
                <div className="flex items-center gap-1">
                  <Button type="button" size="sm" variant="outline" disabled={busy || index === 0}
                    aria-label={`Move page ${index + 1} up`} onClick={() => movePage(index, -1)}>Up</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || index === files.length - 1}
                    aria-label={`Move page ${index + 1} down`} onClick={() => movePage(index, 1)}>Down</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    aria-label={`Remove page ${index + 1}`} onClick={() => changeFiles(files.filter((_, i) => i !== index))}>Remove</Button>
                </div>
              </li>
            ))}</ol>
          </>}
          {(error || job?.error_message) && <p role="alert" className="text-sm text-red-800">{error || job?.error_message}</p>}
          {busy && <p role="status" className="text-sm">{upload.isPending ? uploadProgress : job?.status === "QUEUED" ? "Waiting for the extraction worker…" : "Reading document photos…"}</p>}
          {status.isError && <Button variant="outline" onClick={() => void status.refetch()}>Retry status check</Button>}
          {itemCatalog && job?.extraction && (job.status === "READY" || job.status === "SAVED")
            && <ItemMasterReview job={job} files={files} catalog={itemCatalog} />}
          {!itemCatalog && job?.status === "READY" && job.extraction && <ReceivingPhotoReview key={job.id} job={job} files={files} onSaving={setSaving} onSaved={saved => {
            queryClient.setQueryData(["receiving-photo-import", saved.id], saved);
            void queryClient.invalidateQueries({ queryKey: ["goods-receipts"] });
          }} />}
          {!itemCatalog && job?.status === "SAVED" && <div role="status" className="space-y-2">
            <p>{job.receipt_ids.length} Receiving draft{job.receipt_ids.length === 1 ? "" : "s"} saved.</p>
            <ul className="space-y-1">{job.receipt_ids.map(id => <li key={id}>
              <Link className="text-blue-700 underline" to={`/receiving/${id}`} onClick={onClose}>Open Receiving draft #{id}</Link>
            </li>)}</ul>
          </div>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>Close</Button>
          {(!job || job.status === "FAILED" || busy) && <Button disabled={!files.length || busy} onClick={readPhotos}>Read Photos</Button>}
          {!itemCatalog && job?.status === "READY" && <Button type="submit" form="receiving-photo-review" loading={saving}>Save Receiving Draft</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
