import api from "@/api/client";
import type {
  FinanceActivityEvent,
  FinanceAllowedActions,
  FinancePage,
  FinancePageParams,
  RawPaymentStatus,
} from "@/modules/finance/types";

export type InvoiceLine = {
  id?: number;
  product_id?: number | null;
  product_code?: string | null;
  product_name?: string | null;
  purchase_order_item_id?: number | null;
  goods_receipt_item_id?: number | null;
  description: string;
  quantity: number;
  uom?: string | null;
  unit_price: number;
  line_amount?: number;
  is_taxable?: boolean;
  tax_rate?: number;
  tax_amount?: number;
  line_total?: number;
  account_id?: number | null;
  account_code?: string | null;
  account_name?: string | null;
  department_id?: number | null;
  notes?: string | null;
  fixed_asset?: { id: number; asset_number: string; status: string } | null;
  asset_reclassification?: {
    journal_id: number;
    journal_number: string;
    status: string;
    account_code: string | null;
    account_name: string | null;
  } | null;
};

export type ThreeWayMatchLine = {
  invoice_line_id?: number | null;
  product_id?: number | null;
  product_code?: string | null;
  product_name?: string | null;
  receipt_item_id?: number | null;
  purchase_order_item_id?: number | null;
  received_quantity: number;
  previously_invoiced_quantity: number;
  available_quantity: number;
  invoice_quantity: number;
  po_unit_price?: number | null;
  receipt_unit_cost?: number | null;
  invoice_unit_price: number;
  price_difference?: number | null;
  is_taxable?: boolean;
  tax_rate?: number;
  tax_amount?: number;
  reference_taxable?: boolean | null;
  reference_tax_rate?: number | null;
  uom?: string | null;
  reference_uom?: string | null;
  status: "MATCHED" | "MISMATCH";
  issues: string[];
};

export type ThreeWayMatch = {
  status: "MATCHED" | "MISMATCH" | "NOT_APPLICABLE";
  can_verify: boolean;
  message: string;
  supplier_match: boolean;
  line_count: number;
  matched_lines: number;
  issues: string[];
  lines: ThreeWayMatchLine[];
};

export type SupplierInvoiceStatus = "DRAFT" | "VERIFIED" | "REJECTED" | "POSTED" | "VOID";

export type SupplierInvoice = {
  id: number;
  internal_invoice_number: string;
  supplier_invoice_number: string;
  supplier_document_total?: number | null;
  supplier_document_url?: string | null;
  shipping_fee_amount?: number;
  admin_fee_amount?: number;
  other_fee_amount?: number;
  other_fee_description?: string | null;
  shipping_fee_account_id?: number | null;
  admin_fee_account_id?: number | null;
  other_fee_account_id?: number | null;
  auto_prepared_from_receiving?: boolean;
  supplier_reference_pending?: boolean;
  supplier_id: number;
  supplier_name: string;
  invoice_date: string;
  received_date?: string | null;
  due_date?: string | null;
  purchase_order_id?: number | null;
  purchase_order_number?: string | null;
  goods_receipt_id?: number | null;
  receipt_number?: string | null;
  business_unit_id?: number | null;
  department_id?: number | null;
  department_name?: string | null;
  location_id?: number | null;
  location_name?: string | null;
  currency: string;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  withholding_tax_amount: number;
  total_amount: number;
  paid_amount?: number;
  balance_amount?: number;
  payment_status?: RawPaymentStatus;
  tax_invoice_number?: string | null;
  tax_invoice_date?: string | null;
  supplier_is_pkp?: boolean;
  status: SupplierInvoiceStatus;
  notes?: string | null;
  source_type: string;
  lines: InvoiceLine[];
  three_way_match?: ThreeWayMatch;
  accounting_readiness?: { is_ready: boolean; blockers: Array<{ code: string; message: string }> };
  related_journal?: { id: number; journal_number: string; status: string } | null;
  allowed_actions?: FinanceAllowedActions;
  activity_history?: FinanceActivityEvent[];
};

export type InvoicePayload = {
  supplier_invoice_number: string;
  supplier_document_total?: number | null;
  supplier_document_url?: string | null;
  shipping_fee_amount?: number;
  admin_fee_amount?: number;
  other_fee_amount?: number;
  other_fee_description?: string | null;
  shipping_fee_account_id?: number | null;
  admin_fee_account_id?: number | null;
  other_fee_account_id?: number | null;
  supplier_id: number;
  invoice_date: string;
  received_date?: string | null;
  due_date?: string | null;
  purchase_order_id?: number | null;
  goods_receipt_id?: number | null;
  business_unit_id?: number | null;
  department_id?: number | null;
  location_id?: number | null;
  currency: string;
  discount_amount: number;
  withholding_tax_amount: number;
  tax_amount?: number;
  tax_invoice_number?: string | null;
  tax_invoice_date?: string | null;
  notes?: string | null;
  source_type: string;
  lines: InvoiceLine[];
};

export type EligibleReceiptSource = {
  id: number;
  receipt_number: string;
  purchase_order_id?: number | null;
  supplier_id?: number | null;
  supplier_name?: string | null;
  business_unit_id?: number | null;
  department_id?: number | null;
  location_id?: number | null;
  received_at?: string | null;
};

export type SupplierInvoiceQuery = FinancePageParams & {
  supplier_id?: number;
  location_id?: number;
  source_type?: string;
  payment_status?: RawPaymentStatus;
};

export type InvoiceAction = "verify" | "reject" | "generate-journal" | "void";

export const listInvoices = async (params: SupplierInvoiceQuery = {}) =>
  (await api.get<FinancePage<SupplierInvoice>>("/supplier-invoices", { params })).data;
export const listEligibleReceiptSources = async () => (await api.get<EligibleReceiptSource[]>("/supplier-invoice-sources/eligible-receipts")).data;
export const getInvoice = async (id: number) => (await api.get<SupplierInvoice>(`/supplier-invoices/${id}`)).data;
export const prepareInvoiceFromReceipt = async (receiptId: number) =>
  (await api.post<SupplierInvoice>(`/supplier-invoices/prepare-from-receipt/${receiptId}`)).data;
export const createInvoice = async (payload: InvoicePayload) => (await api.post<SupplierInvoice>("/supplier-invoices", payload)).data;
export const updateInvoice = async (id: number, payload: InvoicePayload) => (await api.patch<SupplierInvoice>(`/supplier-invoices/${id}`, payload)).data;
export const invoiceAction = async (id: number, action: InvoiceAction) => (await api.post(`/supplier-invoices/${id}/${action}`)).data;
export const adminUnpostInvoice = async (id: number) => (await api.post(`/supplier-invoices/${id}/unpost`)).data;
export const adminReopenInvoice = async (id: number, reason?: string) => (await api.post(`/supplier-invoices/${id}/reopen`, {reason})).data;

export const reclassifyInvoiceAsset = async (
  id: number,
  payload: { line_id: number; asset_account_id: number; posting_date: string },
) => (await api.post(`/supplier-invoices/${id}/reclassify-asset`, payload)).data;
