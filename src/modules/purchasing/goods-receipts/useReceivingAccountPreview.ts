import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import api from "@/api/client";

export type PreviewAccount = {
  id: number;
  account_code: string;
  account_name: string;
};

export type PreviewResolution = {
  account: PreviewAccount | null;
  source: "item" | "category" | "expense_pair" | "location" | "global" | null;
  error: string | null;
};

export type ReceivingAccountPreview = {
  product_id: number;
  code: string | null;
  inventory_treatment: string | null;
  category: {
    group_name: string;
    subgroup_name: string | null;
    inventory_treatment: string;
    expense_account: PreviewAccount | null;
    inventory_account: PreviewAccount | null;
    asset_account: PreviewAccount | null;
  } | null;
  warehouse: PreviewResolution;
  direct_use: PreviewResolution;
  fixed_asset: PreviewResolution;
};

/**
 * Resolve the account each receiving destination would post to. The backend
 * uses the same resolver as posting, so the label explains the journal instead
 * of guessing it in the browser.
 */
export function useReceivingAccountPreview(
  productIds: Array<number | undefined | null>,
  locationId?: number | null,
  enabled = true,
) {
  const ids = useMemo(
    () =>
      [...new Set(productIds.map(Number).filter((value) => Number.isFinite(value) && value > 0))].sort(
        (left, right) => left - right,
      ),
    [productIds],
  );

  const query = useQuery({
    queryKey: ["receiving-account-preview", ids.join(","), locationId ?? null],
    queryFn: async () =>
      (
        await api.get<{ items: ReceivingAccountPreview[] }>("/products/accounting-preview", {
          params: { ids: ids.join(","), location_id: locationId ?? undefined },
        })
      ).data.items,
    enabled: enabled && ids.length > 0,
    staleTime: 60_000,
  });

  const byProduct = useMemo(
    () => new Map((query.data ?? []).map((item) => [item.product_id, item])),
    [query.data],
  );

  return { ...query, byProduct };
}
