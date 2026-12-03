import { useQuery } from "@tanstack/react-query";
import api from "@/api/client";
import type { ProductComboboxOption } from "@/components/form/ProductCombobox";
import type { PurchaseCatalog } from "@/modules/master/products/components/InvoiceProductForm";

export const receivingPhotoImportPath = "/goods-receipts/photo-imports";

export function useReceivingPhotoAvailability(canUse: boolean) {
  return useQuery({
    queryKey: ["receiving-photo-import-availability"],
    queryFn: async () => (await api.get<{ enabled: boolean }>(`${receivingPhotoImportPath}/availability`)).data.enabled,
    enabled: canUse,
    staleTime: 60_000,
    retry: false,
  });
}

type Candidate = ProductComboboxOption & { is_active: boolean };

export type PhotoItemMatch = {
  group: number;
  status: "MATCHED" | "REVIEW" | "MISSING" | "UNREADABLE";
  product: ProductComboboxOption | null;
  candidates: Candidate[];
};

export function usePhotoItemMatches(jobId: string, catalog: PurchaseCatalog | "") {
  return useQuery({
    queryKey: ["photo-item-matches", jobId, catalog],
    queryFn: async () => (await api.get<{ lines: PhotoItemMatch[] }>(`${receivingPhotoImportPath}/${jobId}/item-matches`, {
      params: { catalog_type: catalog },
    })).data.lines,
    enabled: Boolean(catalog),
  });
}
