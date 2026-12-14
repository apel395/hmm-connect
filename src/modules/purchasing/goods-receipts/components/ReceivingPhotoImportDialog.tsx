import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import PageHeader from "@/components/common/PageHeader";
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
import { PURCHASING_FIELD, PURCHASING_LINE_INPUT, PURCHASING_TEXTAREA } from "../../components/purchasingFields";
import { findPhotoCostDifferences, photoLineDpp } from "../photoCostReview";
import { destinationError, destinationFor, type LineRouting } from "../destination";
import ReceivingDestinationField from "./ReceivingDestinationField";
import PhotoItemMatchPicker from "./PhotoItemMatchPicker";
import { useReceivingAccountPreview } from "../useReceivingAccountPreview";
import { receivingPhotoImportPath as path, usePhotoItemMatches } from "../hooks/useReceivingPhotoImport";

type Extraction = {
  document_type?: string;
  supplier_name: string | null;
  document_number?: string | null;
  document_date?: string | null;
  header_delivery_date?: string | null;
  suggested_receiving_date?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  purchase_order_number?: string | null;
  delivery_note_number: string | null;
  warnings: string[];
  printed_totals?: Partial<Record<"subtotal" | "ppn" | "grand_total", string>>;
  printed_page_numbers?: (number | null)[];
  lines: {
    page: number;
    description: string | null;
    item_code: string | null;
    unit: string | null;
    unit_cost: string | null;
    row_number?: number | null;
    printed_line_dpp?: string | null;
    ppn_rate?: string | null;
    ppn_amount?: string | null;
    ppn_needs_review?: boolean;
    quantities: { delivery_date: string | null; quantity: string | null }[];
  }[];
};

type Job = {
  id: string;
  status: "UPLOADING" | "QUEUED" | "PROCESSING" | "READY" | "SAVED" | "FAILED";
  extraction: Extraction | null;
  review_progress?: ReviewProgress | null;
  error_message: string | null;
  receipt_ids: number[];
  uploaded_pages?: number[];
};

type PhotoDraftSummary = {
  id: string;
  status: Job["status"];
  name: string | null;
  created_at: string;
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
  taxRate: string;
  printedTax?: string | null;
  taxNeedsReview?: boolean;
  product?: ProductComboboxOption;
  matchOverride?: boolean;
  expenseAccount?: number | null;
};

type ReviewProgress = {
  revision?: string;
  receivingDate: string;
  catalog: PurchaseCatalog | "";
  reference: string;
  notes: string;
  supplierSearch: string;
  supplierChoice?: number | null;
  unit?: number;
  location?: number;
  department?: number;
  warehouse?: number;
  currentPhoto: number;
  lines: ReviewLine[];
};

const emptyLine: Omit<ReviewLine, "id"> = { page: 0, source: "", printedName: "", unit: "", quantity: "", cost: "", taxRate: "" };
const options = (rows: { id: number; name: string; code?: string }[]) =>
  rows.map(row => ({ id: row.id, label: row.code ? `${row.code} · ${row.name}` : row.name, keywords: [row.name] }));
const money = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const unitCostFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 4 });

function allowsExpenseAccount(line: LineRouting): boolean {
  return destinationFor(line) === "DIRECT_USE" && line.inventory_treatment !== "FIXED_ASSET";
}

function PhotoPreview({ file, jobId, page, compact }: { file?: File; jobId?: string; page?: number; compact?: boolean }) {
  const [url, setUrl] = useState("");
  const storedPhoto = useQuery({
    queryKey: ["receiving-photo-source", jobId, page],
    queryFn: async () => (await api.get<Blob>(`${path}/${jobId}/photos/${page}`, { responseType: "blob" })).data,
    enabled: !file && Boolean(jobId && page),
    staleTime: Infinity,
    gcTime: 0,
  });
  const photo = file ?? storedPhoto.data;
  useEffect(() => {
    if (!photo) return;
    const source = URL.createObjectURL(photo);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [photo]);

  if (!file && storedPhoto.isError) {
    return <Button variant="outline" type="button" onClick={() => void storedPhoto.refetch()}>Retry source photo</Button>;
  }
  return photo && url ? <a href={url} target="_blank" rel="noreferrer">
    <img className={`mx-auto w-full rounded border bg-white object-contain ${compact ? "max-h-40" : "max-h-[65vh]"}`} src={url} alt={file?.name ?? `Source photo ${page}`} />
  </a> : null;
}

function ReceivingPhotoReview({ job, files, onSaved, onSaving, onProgressSaved, onDirtyChange, reviewError, onReviewError }: {
  job: Job;
  files: File[];
  onSaved: (job: Job) => void;
  onSaving: (pending: boolean) => void;
  onProgressSaved: (job: Job) => void;
  onDirtyChange?: (dirty: boolean) => void;
  reviewError: string;
  onReviewError: (message: string) => void;
}) {
  const extracted = job.extraction!;
  const progress = job.review_progress;
  const [reviewRevision] = useState(progress?.revision);
  const photoPages = job.uploaded_pages ?? files.map((_, index) => index + 1);
  const queryClient = useQueryClient();
  const [receivingDate, setReceivingDate] = useState(() => {
    if (progress) return progress.receivingDate;
    if (extracted.suggested_receiving_date !== undefined) return extracted.suggested_receiving_date ?? "";
    if (extracted.header_delivery_date) return extracted.header_delivery_date;
    if (extracted.document_type === "PURCHASE_ORDER") return "";
    const dates = new Set(extracted.lines.flatMap(line =>
      line.quantities.flatMap(entry => entry.delivery_date ? [entry.delivery_date] : [])));
    if (dates.size === 1) return [...dates][0];
    if (dates.size > 1 || extracted.document_type === "RECEIVING_REPORT") return "";
    return extracted.document_date ?? extracted.invoice_date ?? "";
  });
  const { isSuperuser } = useAuthorization();
  const [newItem, setNewItem] = useState<ReviewLine>();
  const [catalog, setCatalog] = useState<PurchaseCatalog | "">(progress?.catalog ?? "");
  const [reference, setReference] = useState(
    progress?.reference ?? extracted.delivery_note_number ?? extracted.document_number ?? extracted.purchase_order_number ?? extracted.invoice_number ?? "",
  );
  const [notes, setNotes] = useState(progress?.notes ?? "");
  const [supplierSearch, setSupplierSearch] = useState(progress?.supplierSearch ?? extracted.supplier_name ?? "");
  const [supplierChoice, setSupplierChoice] = useState<number | null | undefined>(progress?.supplierChoice);
  const [unit, setUnit] = useState<number | undefined>(progress?.unit);
  const [location, setLocation] = useState<number | undefined>(progress?.location);
  const [department, setDepartment] = useState<number | undefined>(progress?.department);
  const [warehouse, setWarehouse] = useState<number | undefined>(progress?.warehouse);
  const [currentPhoto, setCurrentPhoto] = useState(progress?.currentPhoto ?? 0);
  const [taxReviewOnly, setTaxReviewOnly] = useState(false);
  const reviewInputs = useRef(new Map<string, HTMLInputElement>());
  const reviewAlert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (reviewError) reviewAlert.current?.scrollIntoView({ block: "nearest" });
  }, [reviewError]);
  const [sourceLines, setLines] = useState<ReviewLine[]>(() => progress?.lines ?? extracted.lines.flatMap((line, index) =>
    (line.quantities.length ? line.quantities : [{ delivery_date: null, quantity: null }]).map((entry, column) => ({
      id: `${index}-${column}`,
      page: line.page,
      printedName: line.description ?? "",
      sourceLine: index,
      source: [line.description, line.item_code].filter(Boolean).join(" · "),
      unit: line.unit ?? "",
      quantity: entry.quantity ?? "",
      cost: line.unit_cost ?? "",
      taxRate: line.ppn_rate ?? "",
      printedTax: line.ppn_amount,
      taxNeedsReview: line.ppn_needs_review,
    })),
  ));
  const itemMatches = usePhotoItemMatches(job.id, catalog);
  const matchFor = (line: ReviewLine) => line.sourceLine === undefined ? undefined : itemMatches.data?.[line.sourceLine];
  const matchedLines = sourceLines.map(line => {
    const product = line.matchOverride ? undefined : matchFor(line)?.product;
    return product ? { ...line, product, inventory_treatment: product.inventory_treatment,
      expenseAccount: line.expenseAccount === undefined ? product.purchase_account_id : line.expenseAccount } : line;
  });
  const accountPreviews = useReceivingAccountPreview(matchedLines.map(line => line.product?.id), location, true);
  const lines = matchedLines.map(line => {
    const treatment = accountPreviews.byProduct.get(Number(line.product?.id))?.inventory_treatment;
    return treatment ? { ...line, inventory_treatment: treatment } : line;
  });
  const taxReviewCount = lines.filter(line => line.taxNeedsReview && !line.taxRate).length;
  function changeCatalog(value: PurchaseCatalog | "") {
    if (value === catalog) return;
    setCatalog(value);
    setLines(rows => rows.map(row => ({ ...row, product: undefined, matchOverride: false,
      inventory_treatment: undefined, destination_type: null, destination_override_reason: null, expenseAccount: undefined })));
  }

  const suppliers = useSuppliers(supplierSearch.trim(), 50);
  const printedSupplier = extracted.supplier_name?.trim().toLowerCase();
  const exactSuppliers = printedSupplier && supplierSearch.trim().toLowerCase() === printedSupplier
    ? (suppliers.data ?? []).filter(row => row.name.trim().toLowerCase() === printedSupplier)
    : [];
  const supplier = supplierChoice === undefined && exactSuppliers.length === 1
    ? exactSuppliers[0].id : supplierChoice ?? undefined;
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
  const needsExpenses = lines.some(allowsExpenseAccount);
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
      onReviewError(Object.values(fields)[0] || message);
    },
  });

  const reviewValues = {
    catalog, receivingDate, reference, notes, supplierSearch, supplierChoice,
    unit, location, department, warehouse, lines: sourceLines,
  };
  const [initialReview] = useState(() => JSON.stringify(reviewValues));
  const dirty = Boolean(onDirtyChange) && initialReview !== JSON.stringify(reviewValues);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const saveProgress = useMutation({
    mutationFn: async (snapshot: ReviewProgress) => (await api.put<Job>(`${path}/${job.id}/review`, snapshot)).data,
    onMutate: () => onSaving(true),
    onSuccess: onProgressSaved,
    onSettled: () => onSaving(false),
    onError: failure => onReviewError(readPurchasingError(failure).message),
  });

  const patch = (id: string, value: Partial<ReviewLine>) =>
    setLines(current => current.map(line => line.id === id ? { ...line, ...value } : line));

  function submit(event: FormEvent) {
    event.preventDefault();
    onReviewError("");
    if (save.isPending || saveProgress.isPending) return;
    if (((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.name === "save-review-progress") {
      saveProgress.mutate({
        ...reviewValues,
        revision: reviewRevision, currentPhoto,
        lines: sourceLines.map(line => {
          const product = line.product;
          return {
            ...line,
            product: product && {
              id: product.id, code: product.code ?? product.product_code, name: product.name ?? product.product_name,
              uom: product.uom, inventory_treatment: product.inventory_treatment, purchase_account_id: product.purchase_account_id,
            },
          };
        }),
      });
      return;
    }
    if (!catalog) {
      onReviewError("Choose the BUY catalog.");
      return;
    }
    const missingHeader = [
      !supplier && "supplier",
      !unit && "business unit",
      !location && "location",
      !department && "department",
      needsWarehouse && !warehouse && "warehouse",
    ].filter(Boolean);
    if (missingHeader.length) {
      onReviewError(`Complete these fields before saving: ${missingHeader.join(", ")}.`);
      return;
    }
    if (!receivingDate) {
      onReviewError("Confirm the receiving date for this document.");
      return;
    }
    if (taxReviewCount) {
      setTaxReviewOnly(true);
      onReviewError("Review the flagged PPN rows. Enter 0 only for a row without PPN.");
      return;
    }
    if (!lines.length) {
      onReviewError("Add at least one item.");
      return;
    }
    const rowErrors = lines.map(line => {
      if (!line.product) return "Choose an Item Master match.";
      if (!(Number(line.quantity) > 0)) return "Enter a quantity greater than zero.";
      if (!(Number(line.cost) > 0)) return "Enter a unit cost greater than zero.";
      return destinationError(line);
    });
    const invalid = rowErrors.findIndex(Boolean);
    if (invalid >= 0) {
      const sourceLine = lines[invalid].sourceLine;
      const source = sourceLine === undefined ? undefined : extracted.lines[sourceLine];
      const row = source?.row_number ?? invalid + 1;
      onReviewError(`Row ${row} — ${rowErrors[invalid]}`);
      return;
    }
    save.mutate({
      supplier_id: supplier, business_unit_id: unit, location_id: location, department_id: department,
      warehouse_id: needsWarehouse ? warehouse : null,
      catalog_type: catalog,
      delivery_note_number: reference.trim() || null,
      notes: notes.trim() || null,
      deliveries: [{
        date: receivingDate,
        items: lines.map(line => ({
          product_id: line.product!.id, quantity: line.quantity, unit_cost: line.cost,
          is_taxable: Number(line.taxRate) > 0, tax_rate: line.taxRate || "0",
          destination_type: line.destination_type ?? null,
          destination_override_reason: line.destination_override_reason ?? null,
          expense_account_id: allowsExpenseAccount(line) ? line.expenseAccount ?? null : null,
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

  const sourceLineTotals = new Map<number, number>();
  const lineAmounts = lines.map(line => {
    const base = Number(line.quantity) * Number(line.cost);
    const exactDpp = photoLineDpp(line.quantity, line.cost);
    const dpp = exactDpp === null ? Math.round(base * 100) : Number(exactDpp);
    const ppn = Math.round(base * Number(line.taxRate));
    if (line.sourceLine !== undefined) {
      sourceLineTotals.set(line.sourceLine, (sourceLineTotals.get(line.sourceLine) ?? 0) + dpp);
    }
    return { dpp, ppn };
  });
  const reviewedTotal = lineAmounts.reduce((sum, line) => sum + line.dpp, 0) / 100;
  const reviewedTax = lineAmounts.reduce((sum, line) => sum + line.ppn, 0) / 100;
  const totals = [
    { label: "Subtotal (DPP)", calculated: reviewedTotal, printed: extracted.printed_totals?.subtotal },
    { label: "PPN", calculated: reviewedTax, printed: extracted.printed_totals?.ppn },
    { label: "Grand Total", calculated: reviewedTotal + reviewedTax, printed: extracted.printed_totals?.grand_total },
  ];

  const costDifferences = findPhotoCostDifferences(lines, extracted.lines);
  const differenceCount = costDifferences.reduce((count, entry) => count + (entry.swapWith ? 2 : 1), 0);
  const sourceLabel = (entry: Pick<typeof costDifferences[number], "source" | "sourceIndex" | "rows">) =>
    `#${entry.source.row_number ?? entry.sourceIndex + 1} ${entry.rows[0].printedName || "Unreadable item"}`;
  const formatDpp = (value: bigint | null) => value === null ? "—" : money.format(Number(value) / 100);

  function focusReviewField(id: string, field: "quantity" | "cost") {
    setTaxReviewOnly(false);
    requestAnimationFrame(() => {
      const input = reviewInputs.current.get(`${id}:${field}`);
      input?.scrollIntoView({ block: "center", inline: "nearest" });
      input?.focus({ preventScroll: true });
    });
  }

  return (
    <form id="receiving-photo-review" onSubmit={submit} onInvalid={event => {
      const field = event.target;
      if (field instanceof HTMLInputElement && field === field.form?.querySelector("input:invalid")) {
        const label = field.getAttribute("aria-label");
        onReviewError(label ? `${label} — ${field.validationMessage}` : field.validationMessage);
      }
    }} className="grid gap-4 xl:grid-cols-[minmax(18rem,21rem)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-3 self-start xl:sticky xl:top-2 xl:max-h-[calc(100dvh-12rem)] xl:overflow-y-auto xl:overscroll-contain xl:pr-1">
        <div className="flex flex-wrap gap-1" aria-label="Source photos">
          {photoPages.map(page => <Button key={page} type="button" size="sm"
            variant={currentPhoto === page - 1 ? "primary" : "outline"} onClick={() => setCurrentPhoto(page - 1)}>
            Photo {page}
          </Button>)}
        </div>
        {extracted.printed_page_numbers?.[currentPhoto] != null &&
          <p className="text-sm text-slate-600">Printed page {extracted.printed_page_numbers[currentPhoto]}</p>}
        <PhotoPreview file={files[currentPhoto]} jobId={job.id} page={currentPhoto + 1} compact />
        {reviewError && <p ref={reviewAlert} role="alert" className="scroll-mt-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {reviewError}
        </p>}
        {differenceCount > 0 && (
          <fieldset disabled={save.isPending || saveProgress.isPending} className="min-w-0">
            <details className="rounded-lg border border-amber-200 bg-amber-50">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Item review issues ({differenceCount} {differenceCount === 1 ? "row" : "rows"})</summary>
              <p className="px-3 pb-2 text-sm text-slate-700">Check these rows against the original paper. Amounts exclude PPN.</p>
              <ul className="max-h-64 divide-y divide-amber-100 overflow-y-auto border-t border-amber-100 bg-white">
                {costDifferences.map(entry => {
                  const entries = entry.swapWith ? [entry, entry.swapWith] : [entry];
                  return (
                    <li key={entry.sourceIndex} className="space-y-2 px-3 py-2 text-sm">
                      {entries.map((difference, i) => {
                        const row = difference.rows[0];
                        const shiftedCost = entry.swapWith ? entries[1 - i].rows[0].cost : null;
                        const suggested = shiftedCost ?? difference.suggested;
                        const editRow = difference.rows.find(line => !(Number(line.quantity) > 0) || !(Number(line.cost) > 0)) ?? row;
                        const field = Number(editRow.quantity) > 0 ? "cost" : "quantity";
                        return (
                          <div key={difference.sourceIndex}>
                            <div className="font-semibold">{sourceLabel(difference)} · Photo {difference.source.page}</div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                              {difference.singleLine && <span>Qty {row.quantity ? money.format(Number(row.quantity)) : "—"}</span>}
                              {difference.singleLine && <span>Unit cost Rp {row.cost ? unitCostFormat.format(Number(row.cost)) : "—"}</span>}
                              {suggested && <strong>Suggested Rp {unitCostFormat.format(Number(suggested))}</strong>}
                              <span>Printed {formatDpp(difference.printed)}</span>
                              <span>Calculated {formatDpp(difference.calculated)}</span>
                              {difference.printed !== null && difference.calculated !== null &&
                                <span className="font-medium text-amber-800">Difference {formatDpp(difference.calculated - difference.printed)}</span>}
                            </div>
                            {!suggested && <p className="text-slate-600">Check {difference.singleLine ? "quantity and unit cost" : "the split quantities and costs"} on the paper.</p>}
                            <Button size="sm" variant="ghost" type="button" onClick={() => focusReviewField(editRow.id, field)}>{field === "cost" ? "Edit unit cost" : "Edit quantity"}</Button>
                            {!entry.swapWith && suggested && (
                              <Button size="sm" variant="outline" type="button" onClick={() => {
                                if (window.confirm(`Use Rp ${unitCostFormat.format(Number(suggested))} for ${sourceLabel(entry)}?`)) {
                                  patch(row.id, { cost: suggested });
                                }
                              }}>Use suggested cost</Button>
                            )}
                          </div>
                        );
                      })}
                      {entry.swapWith && (
                        <Button size="sm" variant="outline" type="button" onClick={() => {
                          const [first, second] = entries.map(difference => difference.rows[0]);
                          if (!window.confirm(`Swap the unit costs for ${sourceLabel(entry)} and ${sourceLabel(entries[1])}?`)) return;
                          setLines(current => current.map(row => {
                            if (row.id === first.id) return { ...row, cost: second.cost };
                            if (row.id === second.id) return { ...row, cost: first.cost };
                            return row;
                          }));
                        }}>Swap unit costs</Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          </fieldset>
        )}
        {extracted.warnings.length > 0 && (
          <details className="rounded bg-amber-50 p-2 text-sm text-amber-900">
            <summary className="cursor-pointer font-medium">Photo reading warnings ({extracted.warnings.length})</summary>
            {extracted.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
          </details>
        )}
        <fieldset disabled={save.isPending || saveProgress.isPending} className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2">
          <label className="col-span-full text-xs">Search supplier master
            <input value={supplierSearch} className={PURCHASING_FIELD}
              onChange={event => { setSupplierSearch(event.target.value); setSupplierChoice(undefined); }} />
          </label>
          <div className="col-span-full"><SearchableSelect label="Supplier" value={supplier} options={options(suppliers.data ?? [])} onChange={value => setSupplierChoice(value ?? null)}
            placeholder={suppliers.isLoading ? "Searching suppliers…" : "Choose supplier"} /></div>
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
          <label className="text-xs">BUY catalog
            <select className={PURCHASING_FIELD} value={catalog}
              onChange={event => changeCatalog(event.target.value as PurchaseCatalog | "")}>
              <option value="">Choose a catalog</option>
              <option value="HOTEL">Hotel Buy Items</option>
              <option value="CATERING">Catering Buy Items</option>
            </select>
          </label>
          <label className="text-xs">Receipt Date
            <input aria-label="Receipt Date" type="date" min="2026-01-01" className={PURCHASING_FIELD} value={receivingDate}
              onChange={event => setReceivingDate(event.target.value)} />
          </label>
          <label className="col-span-full text-xs">Delivery Note / Reference
            <input className={PURCHASING_FIELD} maxLength={100} value={reference}
              onChange={event => setReference(event.target.value)} />
          </label>
          {extracted.document_type === "PURCHASE_ORDER" && <p className="col-span-full text-xs text-slate-600">
            Confirm the actual receipt date and quantities against the purchase order.
          </p>}
          <label className="col-span-full text-xs">Notes
            <textarea className={PURCHASING_TEXTAREA} value={notes} onChange={event => setNotes(event.target.value)} />
          </label>
        </fieldset>
      </div>
      <div className="min-w-0 space-y-3">
        {itemMatches.isLoading && <p role="status" className="text-xs text-slate-600">Checking Item Master…</p>}
        {itemMatches.isError && <Button type="button" variant="outline" onClick={() => void itemMatches.refetch()}>Retry Item Master check</Button>}
        <fieldset disabled={save.isPending || saveProgress.isPending} className="min-w-0">
          {taxReviewCount > 0 && <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={taxReviewOnly} onChange={event => setTaxReviewOnly(event.target.checked)} />
            Show rows needing PPN review ({taxReviewCount})
          </label>}
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[900px] table-fixed text-left text-xs">
              <colgroup>
                <col className="w-[21%]" />
                <col />
                <col className="w-[92px]" />
                <col className="w-[120px]" />
                <col className="w-[76px]" />
                <col className="w-[108px]" />
                <col className="w-[72px]" />
              </colgroup>
              <thead className="bg-slate-100">
                <tr>
                  <th scope="col" className="p-2">Printed item</th>
                  <th scope="col" className="p-2">Item Master / destination</th>
                  <th scope="col" className="p-2">{extracted.document_type === "RECEIVING_REPORT" ? "Qty RR" : "Qty"}</th>
                  <th scope="col" className="p-2">Unit cost</th>
                  <th scope="col" className="p-2">PPN %</th>
                  <th scope="col" className="p-2 text-right">Line total (Rp)</th>
                  <th scope="col" className="p-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  if (taxReviewOnly && taxReviewCount && !line.taxNeedsReview) return null;
                  const source = line.sourceLine === undefined ? undefined : extracted.lines[line.sourceLine];
                  const printedDpp = source?.printed_line_dpp;
                  const dppDiffers = printedDpp != null && line.sourceLine !== undefined
                    && Math.round(Number(printedDpp) * 100) !== sourceLineTotals.get(line.sourceLine);
                  return <tr key={line.id} className="border-t align-top">
                    <td className="break-words p-2">
                      {source?.row_number != null && <span className="mr-1 text-slate-500">#{source.row_number}</span>}
                      {line.source || (line.page ? "Unreadable item" : "Manual row")}
                      {dppDiffers && <span className="block text-amber-800">Check printed DPP Rp {money.format(Number(printedDpp))}</span>}
                      {line.unit && <span className="block text-slate-500">{line.unit}</span>}
                      {line.page > 0 && photoPages.includes(line.page) && <button type="button" className="text-blue-700 underline" onClick={() => setCurrentPhoto(line.page - 1)}>Photo {line.page}</button>}
                    </td>
                    <td className="break-words p-2">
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
                        <ReceivingDestinationField name={line.product.name ?? `row ${index + 1}`} line={line} preview={accountPreviews.byProduct.get(Number(line.product.id))} onChange={value => patch(line.id, value)} />
                        {allowsExpenseAccount(line) && (
                          <select aria-label={`Expense account for row ${index + 1}`} className={PURCHASING_FIELD}
                            value={line.expenseAccount ?? ""} onChange={event => patch(line.id, { expenseAccount: Number(event.target.value) || null })}>
                            <option value="">Item expense mapping</option>
                            {expenses.data?.map(account => <option key={account.id} value={account.id}>{account.account_code} · {account.account_name}</option>)}
                          </select>
                        )}
                      </>}
                    </td>
                    <td className="p-2"><input ref={input => {
                      if (input) reviewInputs.current.set(`${line.id}:quantity`, input);
                      else reviewInputs.current.delete(`${line.id}:quantity`);
                    }} aria-label={`Quantity for row ${index + 1}`} type="number" min="0.01" step="0.01"
                      className={PURCHASING_FIELD} value={line.quantity} onChange={event => patch(line.id, { quantity: event.target.value })} /></td>
                    <td className="p-2"><input ref={input => {
                      if (input) reviewInputs.current.set(`${line.id}:cost`, input);
                      else reviewInputs.current.delete(`${line.id}:cost`);
                    }} aria-label={`Unit cost for row ${index + 1}`} type="number" min="0.0001" step="0.0001"
                      className={PURCHASING_FIELD} value={line.cost} onChange={event => patch(line.id, { cost: event.target.value })} /></td>
                    <td className="p-2">
                      <input aria-label={`PPN rate for row ${index + 1}`} type="number" min="0" max="100" step="0.01"
                        className={PURCHASING_LINE_INPUT} value={line.taxRate} onChange={event => patch(line.id, { taxRate: event.target.value })} />
                      {line.taxNeedsReview && !line.taxRate && <p className="text-amber-800">
                        {line.printedTax ? `Check printed PPN Rp ${money.format(Number(line.printedTax))}` : "Check PPN on the photo"}
                      </p>}
                    </td>
                    <td className="p-2 text-right font-medium tabular-nums">
                      {Number(line.quantity) > 0 && Number(line.cost) > 0 && (!line.taxNeedsReview || line.taxRate)
                        ? money.format((lineAmounts[index].dpp + lineAmounts[index].ppn) / 100)
                        : "—"}
                    </td>
                    <td className="p-2"><button type="button" className="text-red-700 hover:underline" aria-label={`Remove row ${index + 1}`}
                      onClick={() => setLines(current => current.filter(row => row.id !== line.id))}>Remove</button></td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <Button className="mt-2" variant="outline" type="button"
            onClick={() => setLines(current => [...current, { ...emptyLine, id: crypto.randomUUID() }])}>Add Item</Button>
        </fieldset>
        {lines.length > 0 && <table className="w-full text-right text-sm tabular-nums">
          <thead><tr>
            <th scope="col" className="text-left">Totals (Rp)</th>
            <th scope="col">Calculated</th>
            <th scope="col">Printed</th>
            <th scope="col">Difference</th>
          </tr></thead>
          <tbody>{totals.map(({ label, calculated, printed }) => {
            const difference = printed === undefined ? null : Math.round((calculated - Number(printed)) * 100) / 100;
            return <tr key={label} className="border-t">
              <th scope="row" className="py-1 text-left font-medium">{label}</th>
              <td>{money.format(calculated)}</td>
              <td>{printed === undefined ? "—" : money.format(Number(printed))}</td>
              <td className={difference ? "font-medium text-amber-800" : undefined}>
                {difference === null ? "—" : money.format(difference)}
              </td>
            </tr>;
          })}</tbody>
        </table>}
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
  return <ReceivingPhotoImportWorkspace onClose={onClose} itemCatalog={itemCatalog} />;
}

export function ReceivingPhotoImportWorkspace({ onClose, itemCatalog, page }: {
  onClose: () => void;
  itemCatalog?: PurchaseCatalog;
  page?: { jobId?: string; onJobChange: (id?: string) => void; onDirtyChange: (dirty: boolean) => void; onBack: () => void };
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [dialogJobId, setDialogJobId] = useState<string>();
  const [uploadedJobId, setUploadedJobId] = useState<string>();
  const jobId = page ? page.jobId : dialogJobId;
  const setJobId = page?.onJobChange ?? setDialogJobId;
  const [uploadProgress, setUploadProgress] = useState("");
  const [error, setError] = useState("");
  const [reviewError, setReviewError] = useState("");
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["receiving-photo-import", jobId],
    queryFn: async () => (await api.get<Job>(`${path}/${jobId}`)).data,
    enabled: Boolean(jobId),
    refetchInterval: query => ["QUEUED", "PROCESSING"].includes(query.state.data?.status ?? "") ? 2500 : false,
  });
  const job = status.data;
  const drafts = useQuery({
    queryKey: ["receiving-photo-drafts"],
    queryFn: async () => (await api.get<{ jobs: PhotoDraftSummary[] }>(path)).data.jobs,
    enabled: !itemCatalog && !jobId,
  });
  const retry = useMutation({
    mutationFn: async (id: string) => (await api.post<Job>(`${path}/uploads/${id}/complete`)).data,
    onSuccess: data => queryClient.setQueryData(["receiving-photo-import", data.id], data),
    onError: failure => setError(readPurchasingError(failure).message),
  });
  const upload = useMutation({
    mutationFn: () => uploadDocumentPhotos(files, setUploadProgress),
    onSuccess: data => {
      queryClient.setQueryData(["receiving-photo-import", data.id], data);
      setUploadedJobId(data.id);
      setJobId(data.id);
      void queryClient.invalidateQueries({ queryKey: ["receiving-photo-drafts"] });
    },
    onError: failure => setError(readPurchasingError(failure).message),
  });
  const reread = useMutation({
    mutationFn: async ({ id, revision }: { id: string; revision?: string }) => (
      await api.post<Job>(`${path}/${id}/reread`, undefined, { params: { discard_review_revision: revision } })
    ).data,
    onSuccess: data => {
      queryClient.setQueryData(["receiving-photo-import", data.id], data);
      queryClient.removeQueries({ queryKey: ["photo-item-matches", data.id] });
    },
    onError: failure => setReviewError(readPurchasingError(failure).message),
  });
  const busy = upload.isPending || reread.isPending || retry.isPending || job?.status === "QUEUED" || job?.status === "PROCESSING";
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const onDirtyChange = page?.onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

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
    setReviewError("");
  }

  function movePage(index: number, offset: number) {
    const next = [...files];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    changeFiles(next);
  }

  const title = itemCatalog ? "Add Item Master from Photos" : "Upload Historical Receiving Photos";
  const content = <>
          {!itemCatalog && !jobId && drafts.data && drafts.data.length > 0 && <div>
            <h3 className="mb-2 text-sm font-semibold">Recent photo drafts</h3>
            <ul className="space-y-1">
              {drafts.data.map(draft => <li key={draft.id}>
                <Button variant="outline" type="button" disabled={upload.isPending} onClick={() => {
                  setFiles([]);
                  setError("");
                  setReviewError("");
                  setJobId(draft.id);
                }}>{draft.name ?? "Document photos"} · {new Date(draft.created_at).toLocaleDateString("id-ID")} · {
                  draft.status === "READY" ? "Ready to review" : draft.status === "FAILED" ? "Read failed" : "Reading"
                }</Button>
              </li>)}
            </ul>
          </div>}
          {!itemCatalog && !jobId && drafts.isError && <Button type="button" variant="outline"
            onClick={() => void drafts.refetch()}>Retry loading photo drafts</Button>}
          {!itemCatalog && jobId && !upload.isPending && <Button type="button" variant="outline" disabled={saving || reread.isPending}
            onClick={() => changeFiles([])}>Back to photo drafts</Button>}
          {jobId && status.isLoading && <p role="status">Loading photo draft…</p>}
          {(!jobId || job?.status === "FAILED" || busy) && <>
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
          {!itemCatalog && (job?.status === "QUEUED" || job?.status === "PROCESSING") &&
            <p className="text-sm text-slate-600">You can leave this page while the photos are being read. Reopen the result from Recent photo drafts.</p>}
          {status.isError && <Button variant="outline" onClick={() => void status.refetch()}>Retry status check</Button>}
          {itemCatalog && job?.extraction && (job.status === "READY" || job.status === "SAVED")
            && <ItemMasterReview job={job} files={files} catalog={itemCatalog} />}
          {!itemCatalog && job?.status === "READY" && job.extraction && <ReceivingPhotoReview key={job.id} job={job} files={page && uploadedJobId !== job.id ? [] : files} onDirtyChange={page ? setDirty : undefined} reviewError={reviewError} onReviewError={setReviewError} onSaving={setSaving} onProgressSaved={saved => {
            queryClient.setQueryData(["receiving-photo-import", saved.id], saved);
            void queryClient.invalidateQueries({ queryKey: ["receiving-photo-drafts"] });
            toast.success("Photo review progress saved.");
            onClose();
          }} onSaved={saved => {
            queryClient.setQueryData(["receiving-photo-import", saved.id], saved);
            void queryClient.invalidateQueries({ queryKey: ["goods-receipts"] });
            void queryClient.invalidateQueries({ queryKey: ["receiving-photo-drafts"] });
          }} />}
          {!itemCatalog && job?.status === "SAVED" && <div role="status" className="space-y-2">
            <p>{job.receipt_ids.length} Receiving draft{job.receipt_ids.length === 1 ? "" : "s"} saved.</p>
            <ul className="space-y-1">{job.receipt_ids.map(id => <li key={id}>
              <Link className="text-blue-700 underline" to={`/receiving/${id}`} onClick={page ? undefined : onClose}>Open Receiving draft #{id}</Link>
            </li>)}</ul>
          </div>}
  </>;
  const actions = <>
          {!page && <Button variant="outline" disabled={saving || upload.isPending} onClick={onClose}>Close</Button>}
          {job?.status === "FAILED" && !files.length && <Button loading={retry.isPending}
            onClick={() => { setError(""); retry.mutate(job.id); }}>Retry saved photos</Button>}
          {(!job || job.status === "FAILED" || busy) && files.length > 0 &&
            <Button disabled={busy} onClick={readPhotos}>Read Photos</Button>}
          {!itemCatalog && job?.status === "READY" && <Button type="button" variant="outline"
            disabled={saving} loading={reread.isPending} onClick={() => {
              const revision = job.review_progress?.revision;
              if ((revision || dirty) && !window.confirm("Re-reading replaces your review edits. Continue?")) return;
              setError("");
              setReviewError("");
              reread.mutate({ id: job.id, revision });
            }}>Re-read and check totals</Button>}
          {!itemCatalog && job?.status === "READY" && <>
            <Button type="submit" form="receiving-photo-review" disabled={reread.isPending || saving}>Save Receiving Draft</Button>
            <Button variant="outline" type="submit" form="receiving-photo-review" formNoValidate
              name="save-review-progress" disabled={reread.isPending || saving}>Save progress &amp; close</Button>
          </>}
  </>;

  if (page) return (
    <section className="space-y-4">
      <PageHeader title={title} actions={
        <Button type="button" variant="outline" onClick={page.onBack}>Back to Receiving</Button>
      } />
      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-3 sm:p-4">{content}</div>
      <div className="sticky bottom-0 z-20 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-3 py-2">
        {actions}
      </div>
    </section>
  );

  return (
    <Dialog open onOpenChange={value => { if (!value && !saving && !upload.isPending) onClose(); }}>
      <DialogContent className="max-w-[1450px]">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <DialogBody className="space-y-4">{content}</DialogBody>
        <DialogFooter>{actions}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
