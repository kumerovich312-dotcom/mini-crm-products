// Types and labels of the stock module that the browser may import too (no database code here).

export type WarehouseKind = "shop" | "warehouse" | "pickup";

export const WAREHOUSE_KINDS: WarehouseKind[] = ["shop", "warehouse", "pickup"];

export const WAREHOUSE_KIND_LABELS: Record<WarehouseKind, string> = {
  shop: "Магазин",
  warehouse: "Склад",
  pickup: "Пункт выдачи",
};

export type Warehouse = {
  id: string;
  name: string;
  kind: WarehouseKind;
  address: string | null;
  phone: string | null;
  sellsHere: boolean;
  botMentions: boolean;
  isMain: boolean;
  sortOrder: number;
  archivedAt: string | null;
};

export type WarehouseRow = Warehouse & {
  /** Pieces on hand at this point. */
  quantity: number;
  /** Stock at average cost; null when the cost of some pieces is unknown and none is known. */
  value: number | null;
  /** Pieces whose cost is unknown (entered without a price). */
  unknownCost: number;
  /** Any document ever used this point: then it can only be archived, not deleted. */
  hasDocuments: boolean;
  /** Drafts that use this point. */
  drafts: number;
};
