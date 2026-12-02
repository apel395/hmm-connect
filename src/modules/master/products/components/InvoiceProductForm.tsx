import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { productApi } from "../api/productApi";
import { useCreateProduct } from "../hooks/useProducts";
import type { Product, ProductCreateRequest } from "../types";
import ProductForm from "./ProductForm";

export type PurchaseCatalog = "CATERING" | "HOTEL";

export default function InvoiceProductForm({
  name, uom, catalog, onClose, onCreated,
}: {
  name: string;
  uom: string;
  catalog: PurchaseCatalog;
  onClose: () => void;
  onCreated: (product: Product) => void;
}) {
  const purchaseSeed = useMemo(() => ({ name, uom }), [name, uom]);
  const groups = useQuery({
    queryKey: ["product-classification-master", "BUY", catalog],
    queryFn: async () => (await productApi.classificationMaster("BUY", catalog)).data,
  });
  const create = useCreateProduct();

  async function submit(payload: ProductCreateRequest) {
    if (create.isPending) return;
    try {
      const response = await create.mutateAsync(payload);
      onCreated(response.data);
      toast.success("Item Master saved");
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      toast.error(typeof detail === "string" ? detail : "Unable to save item");
    }
  }

  return <ProductForm open itemType="BUY" catalogType={catalog} purchaseSeed={purchaseSeed}
    groups={groups.data ?? []} loading={groups.isLoading || create.isPending}
    onClose={() => { if (!create.isPending) onClose(); }} onSubmit={submit} />;
}
