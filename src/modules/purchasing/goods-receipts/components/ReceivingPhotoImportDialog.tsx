import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import api from "@/api/client";
import ProductCombobox, { type ProductComboboxOption } from "@/components/form/ProductCombobox";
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
import { receivingPhotoImportPath as path } from "../hooks/useReceivingPhotoImport";

type Extraction = {
  supplier_name: string | null;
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
  status: "QUEUED" | "PROCESSING" | "READY" | "SAVED" | "FAILED";
  extraction: Extraction | null;
  error_message: string | null;
  receipt_ids: number[];
};

type ReviewLine = LineRouting & {
  id: string;
  page: number;
  source: string;
  printedName: string;
  sourceLine?: number;
  unit: string;
  date: string;
  quantity: string;
  cost: string;
  product?: ProductComboboxOption;
  expenseAccount?: number | null;
};

const emptyLine: Omit<ReviewLine, "id"> = { page: 0, source: "", printedName: "", unit: "", date: "", quantity: "", cost: "" };
const options = (rows: { id: number; name: string; code?: string }[]) =>
  rows.map(row => ({ id: row.id, label: row.code ? `${row.code} · ${row.name}` : row.name, keywords: [row.name] }));
const money = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });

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

function InvoiceReview({ job, files, onSaved, onSaving }: {
  job: Job; files: File[]; onSaved: (job: Job) => void; onSaving: (pending: boolean) => void;
}) {
  const extracted = job.extraction!;
  const { isSuperuser } = useAuthorization();
  const [newItem, setNewItem] = useState<ReviewLine>();
  const [chooseCatalog, setChooseCatalog] = useState(false);
  const [catalog, setCatalog] = useState<PurchaseCatalog | "">("");
  const [invoiceNumber, setInvoiceNumber] = useState(extracted.invoice_number ?? "");
  const [invoiceDate, setInvoiceDate] = useState(extracted.invoice_date ?? "");
  const [invoiceTotal, setInvoiceTotal] = useState(extracted.invoice_total ?? "");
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
  const [lines, setLines] = useState<ReviewLine[]>(() => extracted.lines.flatMap((line, index) =>
    (line.quantities.length ? line.quantities : [{ delivery_date: null, quantity: null }]).map((entry, column) => ({
      id: `${index}-${column}`,
      page: line.page,
      printedName: line.description ?? "",
      sourceLine: index,
      source: [line.description, line.item_code].filter(Boolean).join(" · "),
      unit: line.unit ?? "",
      date: entry.delivery_date ?? "",
      quantity: entry.quantity ?? "",
      cost: line.unit_cost ?? "",
    })),
  ));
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
    if (!supplier || !unit || !location || !department || (needsWarehouse && !warehouse)) {
      setError("Confirm the supplier, business unit, location, department, and any required warehouse.");
      return;
    }
    const invalid = lines.findIndex(line => !line.product || !line.date || !(Number(line.quantity) > 0)
      || !(Number(line.cost) > 0) || Boolean(destinationError(line)));
    if (!lines.length || invalid >= 0) {
      setError(invalid >= 0 ? `Review the item, date, quantity, cost and destination on row ${invalid + 1}.` : "Add at least one item.");
      return;
    }
    const dates = [...new Set(lines.map(line => line.date))].sort();
    save.mutate({
      supplier_id: supplier, business_unit_id: unit, location_id: location, department_id: department,
      warehouse_id: needsWarehouse ? warehouse : null, invoice_number: invoiceNumber || null,
      invoice_date: invoiceDate || null, invoice_total: invoiceTotal || null,
      purchase_order_number: poNumber || null, delivery_note_number: doNumber || null,
      deliveries: dates.map(date => ({
        date,
        items: lines.filter(line => line.date === date).map(line => ({
          product_id: line.product!.id, quantity: line.quantity, unit_cost: line.cost,
          destination_type: line.destination_type ?? null,
          destination_override_reason: line.destination_override_reason ?? null,
          expense_account_id: destinationFor(line) === "DIRECT_USE" ? line.expenseAccount : null,
        })),
      })),
    });
  }

  function selectProduct(line: ReviewLine, product: ProductComboboxOption, allUnmatched = false) {
    setLines(current => current.map(row => row.id === line.id
      || (allUnmatched && !row.product && line.sourceLine !== undefined && row.sourceLine === line.sourceLine)
      ? { ...row, product, inventory_treatment: product.inventory_treatment, destination_type: null,
          destination_override_reason: null, expenseAccount: product.purchase_account_id }
      : row));
  }

  const dates = [...new Set(lines.map(line => line.date).filter(Boolean))].sort();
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
            onChange={value => { setUnit(value); setLocation(undefined); setDepartment(undefined); setWarehouse(undefined); }} />
          <SearchableSelect label="Location" value={location} options={options(locations.data ?? [])}
            onChange={value => { setLocation(value); setDepartment(undefined); setWarehouse(undefined); }} disabled={!unit} />
          <SearchableSelect label="Department" value={department} options={options(departments.data ?? [])}
            onChange={setDepartment} disabled={!location} />
          {needsWarehouse && <SearchableSelect label="Warehouse" value={warehouse}
            options={options(warehouses.filter(row => row.is_active && Number(row.location_id) === location))}
            onChange={setWarehouse} disabled={!location} />}
          <label className="text-xs">Supplier invoice number
            <input className={PURCHASING_FIELD} maxLength={100} value={invoiceNumber} onChange={event => setInvoiceNumber(event.target.value)} />
          </label>
          <label className="text-xs">Invoice date
            <input type="date" className={PURCHASING_FIELD} value={invoiceDate} onChange={event => setInvoiceDate(event.target.value)} />
          </label>
          <label className="text-xs">Printed invoice total
            <input type="number" min="0.01" step="0.01" className={PURCHASING_FIELD} value={invoiceTotal} onChange={event => setInvoiceTotal(event.target.value)} />
          </label>
          <label className="text-xs">Supplier PO reference
            <input className={PURCHASING_FIELD} maxLength={100} value={poNumber} onChange={event => setPoNumber(event.target.value)} />
          </label>
          <label className="text-xs">Delivery note reference
            <input className={PURCHASING_FIELD} maxLength={100} value={doNumber} onChange={event => setDoNumber(event.target.value)} />
          </label>
        </fieldset>
        <fieldset disabled={save.isPending} className="min-w-0">
          <div className="overflow-x-auto rounded border">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-100">
                <tr>{["Printed item", "Item master / destination", "Receiving date", "Qty", "Unit cost", ""].map(label => <th scope="col" className="p-2" key={label}>{label}</th>)}</tr>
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
                      <ProductCombobox remote value={line.product?.id} products={line.product ? [line.product] : []}
                        placeholder={line.source ? `Match ${line.source}` : "Choose a BUY item"}
                        onChange={id => { if (!id) patch(line.id, { product: undefined, inventory_treatment: undefined, destination_type: null, expenseAccount: null }); }}
                        onSelect={product => selectProduct(line, product, true)} />
                      {!line.product && isSuperuser() && <button type="button" className="text-blue-700 underline"
                        onClick={() => { setNewItem(line); setCatalog(""); setChooseCatalog(true); }}>Create Item Master</button>}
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
                    <td className="p-2"><input aria-label={`Receiving date for row ${index + 1}`} type="date" min="2026-01-01"
                      className={PURCHASING_FIELD} value={line.date} onChange={event => patch(line.id, { date: event.target.value })} /></td>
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
            onClick={() => setLines(current => [...current, { ...emptyLine, id: crypto.randomUUID(), date: dates.length === 1 ? dates[0] : "" }])}>Add Item</Button>
        </fieldset>
        {dates.length > 0 && <ul className="space-y-1 text-sm">
          {dates.map(date => <li key={date}>{date} · Rp {money.format(lines.filter(line => line.date === date)
            .reduce((sum, line) => sum + Number(line.quantity) * Number(line.cost), 0))}</li>)}
        </ul>}
        {dates.length > 1 && <p className="text-sm text-slate-600">Each receiving date creates a draft. Finance consolidates the receipt lines under the shared supplier invoice in AP.</p>}
      </div>
      {newItem && chooseCatalog && <Dialog open onOpenChange={value => { if (!value) setNewItem(undefined); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Choose Item Catalog</DialogTitle></DialogHeader>
          <DialogBody><label className="block text-sm">Catalog
            <select className={PURCHASING_FIELD} value={catalog} onChange={event => setCatalog(event.target.value as PurchaseCatalog | "")}>
              <option value="">Choose a catalog</option><option value="HOTEL">Hotel Buy Items</option><option value="CATERING">Catering Buy Items</option>
            </select>
          </label></DialogBody>
          <DialogFooter><Button type="button" disabled={!catalog} onClick={() => setChooseCatalog(false)}>Continue</Button></DialogFooter>
        </DialogContent>
      </Dialog>}
      {newItem && catalog && !chooseCatalog && <InvoiceProductForm name={newItem.printedName} uom={newItem.unit} catalog={catalog}
        onClose={() => setNewItem(undefined)}
        onCreated={product => { selectProduct(newItem, product, true); setNewItem(undefined); }} />}
    </form>
  );
}

function ItemMasterReview({ extracted, files, catalog }: { extracted: Extraction; files: File[]; catalog: PurchaseCatalog }) {
  const [newItemIndex, setNewItemIndex] = useState<number>();
  const [matched, setMatched] = useState<Record<number, ProductComboboxOption | undefined>>({});
  const [currentPhoto, setCurrentPhoto] = useState(0);
  const uniqueItems = extracted.lines.flatMap((line, index, all) => {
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
      <ul className="divide-y rounded border">
        {uniqueItems.map(({ line, index }) => <li className="space-y-1 p-2" key={index}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span>{[line.description || "Unreadable item", line.item_code, line.unit].filter(Boolean).join(" · ")}</span>
            {line.page > 0 && line.page <= files.length && <button type="button" className="shrink-0 text-blue-700 underline"
              onClick={() => setCurrentPhoto(line.page - 1)}>Page {line.page}</button>}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <ProductCombobox remote catalogType={catalog} value={matched[index]?.id}
              products={matched[index] ? [matched[index]] : []}
              placeholder={line.description ? `Search for ${line.description}` : "Search Item Master"}
              onChange={id => { if (!id) setMatched(current => ({ ...current, [index]: undefined })); }}
              onSelect={product => setMatched(current => ({ ...current, [index]: product }))} />
            {!matched[index] && <Button type="button" variant="outline" size="sm" onClick={() => setNewItemIndex(index)}>Create Item</Button>}
          </div>
        </li>)}
      </ul>
    </div>
    {newItem && newItemIndex !== undefined && <InvoiceProductForm name={newItem.description ?? ""} uom={newItem.unit ?? ""} catalog={catalog}
      onClose={() => setNewItemIndex(undefined)}
      onCreated={product => { setMatched(current => ({ ...current, [newItemIndex]: product })); setNewItemIndex(undefined); }} />}
  </div>;
}

export default function ReceivingPhotoImportDialog({ onClose, itemCatalog }: { onClose: () => void; itemCatalog?: PurchaseCatalog }) {
  const [files, setFiles] = useState<File[]>([]);
  const [jobId, setJobId] = useState<string>();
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
    mutationFn: async () => {
      const form = new FormData();
      files.forEach(file => form.append("photos", file));
      return (await api.post<Job>(path, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
    },
    onSuccess: data => {
      queryClient.setQueryData(["receiving-photo-import", data.id], data);
      setJobId(data.id);
    },
    onError: failure => setError(readPurchasingError(failure).message),
  });
  const busy = upload.isPending || job?.status === "QUEUED" || job?.status === "PROCESSING";
  const [saving, setSaving] = useState(false);

  function readPhotos() {
    if (!files.length || files.length > 8 || files.reduce((size, file) => size + file.size, 0) > 4 * 1024 * 1024) {
      setError("Select 1 to 8 JPEG or PNG photos, up to 4 MB total.");
      return;
    }
    setError("");
    upload.mutate();
  }

  return (
    <Dialog open onOpenChange={value => { if (!value && !saving) onClose(); }}>
      <DialogContent className="max-w-[1450px]">
        <DialogHeader><DialogTitle>{itemCatalog ? "Add Item Master from Photos" : "Upload Historical Invoice Photos"}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-4">
          {(!job || job.status === "FAILED" || busy) && <>
            <label className="block text-sm">Select all JPEG or PNG pages of one invoice, up to 4 MB total.
              <input type="file" accept="image/jpeg,image/png" multiple disabled={busy} className="mt-1 block max-w-full"
                onChange={event => { setFiles(Array.from(event.target.files ?? [])); setJobId(undefined); setError(""); }} />
            </label>
            <ol className="space-y-1 text-sm text-slate-600">{files.map((file, index) => <li key={`${file.name}-${index}`}>{index + 1}. {file.name}</li>)}</ol>
          </>}
          {(error || job?.error_message) && <p role="alert" className="text-sm text-red-800">{error || job?.error_message}</p>}
          {busy && <p role="status" className="text-sm">{job?.status === "QUEUED" ? "Waiting for the extraction worker…" : "Reading invoice photos…"}</p>}
          {status.isError && <Button variant="outline" onClick={() => void status.refetch()}>Retry status check</Button>}
          {itemCatalog && job?.extraction && (job.status === "READY" || job.status === "SAVED")
            && <ItemMasterReview extracted={job.extraction} files={files} catalog={itemCatalog} />}
          {!itemCatalog && job?.status === "READY" && job.extraction && <InvoiceReview key={job.id} job={job} files={files} onSaving={setSaving} onSaved={saved => {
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
          {!itemCatalog && job?.status === "READY" && <Button type="submit" form="receiving-photo-review" loading={saving}>Save Receiving Drafts</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
