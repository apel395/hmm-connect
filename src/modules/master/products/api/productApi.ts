import api from "@/api/client";

import type { InventoryTreatment, ItemType, TaxCategory } from "../types";
import type { ReceivingAccountPreview } from "@/modules/purchasing/goods-receipts/useReceivingAccountPreview";

import type {
  CategoryPolicy,
  PriceSuggestion,
  ProductDetail,
  ProductCreateRequest,
  ProductUpdateRequest,
  QuickCreateRequest,
} from "../types";

export type ProductListParams = {
  page?: number;
  page_size?: number;
  search?: string;
  active_only?: boolean;
  market_only?: boolean;
  exclude_market?: boolean;
  catalog_type?: "CATERING" | "HOTEL";
  item_type?: ItemType;
  inventory_treatment?: InventoryTreatment;
  tax_category?: TaxCategory;
  location_id?: number;
  business_unit_id?: number;
};

export type ProductClassificationGroup = {
  id: number;
  code: string;
  name: string;
  item_type: ItemType;
  subgroups: Array<{ id: number; code: string; name: string }>;
};

export const productApi = {
  list: (params: ProductListParams = {}) =>
    api.get("/products", { params }),

  classificationMaster: (itemType?: ItemType, catalogType?: "CATERING" | "HOTEL") =>
    api.get<ProductClassificationGroup[]>("/products/classification-master", { params: { item_type: itemType, catalog_type: catalogType } }),

  lookup: (
    search = "",
    limit = 30,
    marketOnly = false,
    excludeMarket = false,
    catalogType?: "CATERING" | "HOTEL",
    locationId?: number,
    businessUnitId?: number,
  ) =>
    api.get("/products/lookup", {
      params: {
        search,
        limit,
        market_only: marketOnly,
        exclude_market: excludeMarket,
        catalog_type: catalogType,
        location_id: locationId,
        business_unit_id: businessUnitId,
      },
    }),

  priceSuggestions: (ids: number[], locationId?: number, businessUnitId?: number) =>
    api.get<{ items: PriceSuggestion[] }>("/products/price-suggestions", {
      params: { ids: ids.join(","), location_id: locationId, business_unit_id: businessUnitId },
    }),

  accountingPreview: (ids: number[], locationId?: number | null) =>
    api.get<{ items: ReceivingAccountPreview[] }>("/products/accounting-preview", {
      params: { ids: ids.join(","), location_id: locationId ?? undefined },
    }),

  categoryPolicy: (params: { subgroup_name: string; group_name?: string; catalog_type?: "CATERING" | "HOTEL" }) =>
    api.get<CategoryPolicy>("/products/category-policy", { params }),

  quickCreate: (payload: QuickCreateRequest) =>
    api.post("/products/quick-create", payload),

  detail: (id: number) =>
    api.get<ProductDetail>(`/products/${id}`),

  create: (payload: ProductCreateRequest) =>
    api.post("/products", payload),

  update: (id: number, payload: ProductUpdateRequest) =>
    api.patch(`/products/${id}`, payload),

  updateTaxProfile: (
    id: number,
    payload: {
      tax_category: "STANDARD" | "EXEMPT" | "NON_TAXABLE" | "SPECIAL";
      is_taxable: boolean;
      tax_rate: number;
      tax_reason?: string | null;
      tax_reference?: string | null;
    },
  ) => api.patch(`/products/${id}/tax-profile`, payload),

  remove: (id: number) =>
    api.delete(`/products/${id}`),
};

export default productApi;
