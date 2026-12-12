export type TaxCategory = "STANDARD" | "EXEMPT" | "NON_TAXABLE" | "SPECIAL" | "REVIEW_REQUIRED";
export type ItemType = "BUY" | "SELL";
export type InventoryTreatment = "STOCK" | "DIRECT_USE" | "FIXED_ASSET" | "NON_STOCK" | "PER_RECEIPT" | "REVIEW_REQUIRED";

export interface Product {
  id: number;
  code: string;
  name: string;
  group_code: string;
  group_name: string;
  subgroup_code: string;
  subgroup_name: string;
  uom: string;
  usage_uom: string;
  conversion: string | number;
  item_type: ItemType;
  catalog_type?: "CATERING" | "HOTEL";
  department_id?: number | null;
  department_name?: string | null;
  reference_cost_method?: "LAST_PURCHASE" | "AVERAGE_PURCHASE" | "MANUAL";
  reference_cost?: string | number;
  reference_cost_source?: string;
  last_purchase_price?: string | number | null;
  average_purchase_price?: string | number | null;
  cost_price: string | number;
  selling_price: string | number;
  sales_service_name?: string | null;
  sales_business_unit_id?: number | null;
  sales_location_id?: number | null;
  service_charge_rate?: number | string;
  pbjt_rate?: string | number;
  sales_ppn_rate?: string | number;
  pph23_rate?: string | number;
  tax_category: TaxCategory;
  is_taxable: boolean;
  tax_rate: string | number;
  tax_reason?: string | null;
  tax_reference?: string | null;
  minimum_stock: string | number;
  inventory_account_id?: number | null;
  purchase_account_id?: number | null;
  cogs_account_id?: number | null;
  asset_account_id?: number | null;
  inventory_treatment: InventoryTreatment;
  is_market_item: boolean;
  is_active: boolean;
  description?: string | null;
}

export interface ProductDetail {
  item: Product;
  sales_scope?: { business_unit: string | null; location: string | null };
  stock: Array<{ warehouse_id: number; warehouse: string | null; quantity: string | number; average_cost: string | number; value: string | number }>;
  purchases: Array<{ order_id: number; po_number: string; order_date: string; supplier: string; quantity: string | number; unit_price: string | number; uom: string }>;
  receiving: Array<{ receipt_id: number; receipt_number: string; received_at: string; quantity: string | number; unit_cost: string | number; warehouse_id: number | null }>;
}

export interface ProductGroup {
  id: number;
  code: string;
  name: string;
  item_type: ItemType;
  subgroups: { id: number; code: string; name: string }[];
}

export interface ProductCreateRequest {
  code: string;
  name: string;
  group_code: string;
  group_name: string;
  subgroup_code: string;
  subgroup_name: string;
  uom: string;
  usage_uom: string;
  conversion: number;
  item_type: ItemType;
  catalog_type?: "CATERING" | "HOTEL";
  department_id?: number | null;
  department_name?: string | null;
  reference_cost_method?: "LAST_PURCHASE" | "AVERAGE_PURCHASE" | "MANUAL";
  reference_cost?: string | number;
  reference_cost_source?: string;
  last_purchase_price?: string | number | null;
  average_purchase_price?: string | number | null;
  cost_price: number;
  selling_price: number;
  sales_service_name?: string | null;
  sales_business_unit_id?: number | null;
  sales_location_id?: number | null;
  service_charge_rate?: number | string;
  pbjt_rate?: number;
  sales_ppn_rate?: number;
  pph23_rate?: number;
  tax_category: TaxCategory;
  is_taxable: boolean;
  tax_rate: number;
  tax_reason?: string | null;
  tax_reference?: string | null;
  minimum_stock: number;
  inventory_account_id?: number | null;
  purchase_account_id?: number | null;
  cogs_account_id?: number | null;
  asset_account_id?: number | null;
  inventory_treatment: InventoryTreatment;
  is_market_item: boolean;
}

export type ProductUpdateRequest = Omit<ProductCreateRequest, "code">;

export interface PriceSuggestion {
  product_id: number;
  cost_price: string | number;
  last_purchase_price?: string | number | null;
  average_purchase_price?: string | number | null;
  location_last_purchase_price?: string | number | null;
  location_last_purchase_date?: string | null;
  location_last_purchase_receipt_number?: string | null;
  suggested_unit_cost?: string | number | null;
  suggested_price_source?: "LOCATION_RECEIPT" | "RECEIPT_HISTORY" | "ITEM_MASTER" | null;
  suggested_price_reference?: string | null;
  suggested_price_date?: string | null;
  suggested_price_location_id?: number | null;
}

export interface CategoryPolicy {
  subgroup_name?: string | null;
  group_name?: string | null;
  catalog_type?: string | null;
  source?: "category" | "history" | null;
  suggested_treatment?: InventoryTreatment | null;
  suggested_expense_account?: { id: number; account_code: string; account_name: string } | null;
  suggested_inventory_account?: { id: number; account_code: string; account_name: string } | null;
  suggested_asset_account?: { id: number; account_code: string; account_name: string } | null;
  requires_choice: boolean;
  options: Array<{ id: number; account_code: string; account_name: string }>;
  note: string;
}

export interface QuickCreateRequest {
  name: string;
  group_code: string;
  subgroup_code: string;
  uom: string;
  usage_uom?: string;
  catalog_type?: "CATERING" | "HOTEL";
  inventory_treatment?: InventoryTreatment;
  inventory_account_id?: number | null;
  purchase_account_id?: number | null;
  asset_account_id?: number | null;
  description?: string | null;
}
