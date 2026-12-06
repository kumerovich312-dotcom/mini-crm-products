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

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export type DocumentKind =
  | "receipt"
  | "posting"
  | "writeoff"
  | "transfer"
  | "count"
  | "customer_return"
  | "supplier_return"
  | "sale";

export type DocumentStatus = "draft" | "posted" | "cancelled";

export type DocumentSource = "manual" | "card" | "import" | "start" | "auto" | "pos" | "order";

export const DOCUMENT_KIND_ORDER: DocumentKind[] = [
  "receipt",
  "posting",
  "writeoff",
  "transfer",
  "count",
  "customer_return",
  "supplier_return",
];

export const DOCUMENT_KINDS: Record<DocumentKind, { label: string; prefix: string; hint: string }> = {
  receipt: { label: "Приёмка", prefix: "ПР", hint: "товар от поставщика" },
  posting: { label: "Оприходование", prefix: "ОП", hint: "без поставщика, начальные остатки" },
  writeoff: { label: "Списание", prefix: "СП", hint: "брак, порча, потеря" },
  transfer: { label: "Перемещение", prefix: "ПМ", hint: "между точками" },
  count: { label: "Инвентаризация", prefix: "ИН", hint: "пересчёт точки" },
  customer_return: { label: "Возврат от покупателя", prefix: "ВП", hint: "товар вернули на точку" },
  supplier_return: { label: "Возврат поставщику", prefix: "ВС", hint: "отдали поставщику" },
  // Written by a sale at a till or by an online order when the goods leave the point; never by hand.
  sale: { label: "Продажа", prefix: "ПД", hint: "товар ушёл покупателю" },
};

export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  draft: "Черновик",
  posted: "Проведён",
  cancelled: "Отменён",
};

export const DOCUMENT_SOURCE_LABELS: Record<DocumentSource, string> = {
  manual: "",
  card: "из карточки товара",
  import: "из импорта",
  start: "перенос остатков",
  auto: "остаток указан вне документов",
  pos: "из кассы",
  order: "из заказа",
};

/** Typical write-off reasons offered in the form; any other text is allowed too. */
export const WRITE_OFF_REASONS = ["Брак", "Порча", "Потеря", "На нужды магазина", "Образец или подарок"];

/** "ПР-0043". */
export function documentNumber(kind: DocumentKind, number: number): string {
  return `${DOCUMENT_KINDS[kind].prefix}-${String(number).padStart(4, "0")}`;
}

export function isDocumentKind(value: unknown): value is DocumentKind {
  return typeof value === "string" && (DOCUMENT_KIND_ORDER as string[]).includes(value);
}

/** Incoming documents carry a purchase price per line. */
export function documentHasPrice(kind: DocumentKind): boolean {
  return kind === "receipt" || kind === "posting";
}

export type StockDocumentListItem = {
  id: string;
  kind: DocumentKind;
  number: number;
  status: DocumentStatus;
  docDate: string;
  createdAt: string;
  warehouseName: string;
  toWarehouseName: string | null;
  supplier: string | null;
  supplierDoc: string | null;
  reason: string | null;
  comment: string | null;
  source: DocumentSource;
  /** Pieces: received, written off, moved; for a count — the difference (+/−). */
  quantity: number;
  /** Sum at purchase price or cost; null when unknown or hidden. */
  amount: number | null;
  authorName: string;
  lines: number;
};

export type StockDocumentLine = {
  id: string | null;
  variantId: string;
  productId: string;
  productName: string;
  /** "38 / чёрный"; empty for a product without variants. */
  variantTitle: string;
  sku: string;
  barcode: string | null;
  expected: number | null;
  quantity: number | null;
  defect: number;
  price: number | null;
  /** On hand at the document's point now (for a draft); null for posted documents. */
  onHand: number | null;
  /** Average cost at the document's point; null when unknown or hidden. */
  avgCost: number | null;
  /** Posted documents: cost of one piece written by the movement (hidden without the cost right). */
  postedCost: number | null;
  /** Posted documents: the change this line made at the document's point (+/−). */
  movedQuantity: number | null;
  /** A service in a sale or a customer's return: the line moves no stock. */
  isService?: boolean;
};

export type StockDocument = {
  id: string;
  kind: DocumentKind;
  number: number;
  status: DocumentStatus;
  docDate: string;
  warehouseId: string;
  toWarehouseId: string | null;
  supplier: string | null;
  /** The supplier card the name leads to (receipts and supplier returns). */
  supplierId: string | null;
  supplierDoc: string | null;
  reason: string | null;
  comment: string | null;
  source: DocumentSource;
  countStartedAt: string | null;
  createdByName: string;
  createdAt: string;
  postedByName: string | null;
  postedAt: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  lines: StockDocumentLine[];
};

/** What the line editor sends: numbers as typed are parsed on the server. */
export type StockDocumentLineInput = {
  variantId: string;
  expected?: number | string | null;
  quantity?: number | string | null;
  defect?: number | string | null;
  price?: number | string | null;
};

export type StockDocumentInput = {
  docDate: string;
  warehouseId: string;
  toWarehouseId?: string | null;
  supplier?: string | null;
  supplierDoc?: string | null;
  reason?: string | null;
  comment?: string | null;
  lines: StockDocumentLineInput[];
};

/** A variant found for a document line (scan, SKU or name). */
export type StockVariantHit = {
  variantId: string;
  productId: string;
  productName: string;
  variantTitle: string;
  sku: string;
  barcode: string | null;
  onHand: number;
  avgCost: number | null;
  price: number;
};

// ---------------------------------------------------------------------------
// «Остатки»: a column per point
// ---------------------------------------------------------------------------

export type StockAvailability = "all" | "in" | "low" | "out";

export type StockGridVariant = {
  variantId: string;
  /** "38 / чёрный"; empty for a product without variants. */
  title: string;
  sku: string;
  isActive: boolean;
  /** Pieces by point id; a point without the variant is absent (= 0). */
  byWarehouse: Record<string, number>;
  total: number;
  reserved: number;
  /** Average cost over all points; null when unknown or hidden. */
  avgCost: number | null;
  /** «Мин.»: at or below it — «мало»; null — not set. */
  min: number | null;
};

export type StockGridProduct = {
  productId: string;
  name: string;
  sku: string;
  photo: string | null;
  /** The product has sizes, colours…: variants are shown as sub-rows. */
  hasOptions: boolean;
  /** Some variant has a minimum: then minimums decide «мало», not «1–3 шт». */
  hasMinimums: boolean;
  variants: StockGridVariant[];
};

export type StockTotals = {
  /** Variants with stock. */
  inStock: number;
  /** Stock at average cost; null without the cost right. */
  value: number | null;
  /** Pieces whose cost is unknown. */
  unknownCost: number;
  reserved: number;
  /** Products that are «мало»: at a variant's minimum, or 1–3 pieces without minimums. */
  low: number;
  /** Active variants with nothing left. */
  out: number;
};
