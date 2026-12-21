import { createContext } from "react";

export type WorkspaceArea =
  | "Master data"
  | "Inventory"
  | "Accounting"
  | "Reports"
  | "Admin"
  | "Audit"
  | "Finance"
  | "Purchasing";
export const DataWorkspaceContext = createContext<{
  area: WorkspaceArea;
  dense: boolean;
  toggleDensity: () => void;
} | null>(null);
