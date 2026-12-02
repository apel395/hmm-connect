import { useQuery } from "@tanstack/react-query";
import api from "@/api/client";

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
