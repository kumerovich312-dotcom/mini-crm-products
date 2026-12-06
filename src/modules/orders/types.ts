// Types and labels of orders and sales that the browser may import too (no database code here).

export type OrderChannel = "shop" | "whatsapp" | "instagram" | "telegram" | "phone" | "site" | "other";
export type OnlineChannel = Exclude<OrderChannel, "shop">;
export type OrderStatus = "new" | "confirmed" | "packed" | "shipped" | "handed" | "done" | "cancelled";
export type PayTerm = "now" | "on_delivery" | "debt" | "later";
export type Delivery = "pickup" | "courier" | "service";

export const ONLINE_CHANNELS: OnlineChannel[] = ["whatsapp", "instagram", "telegram", "phone", "site", "other"];

export const CHANNEL_LABELS: Record<OrderChannel, string> = {
  shop: "Магазин",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  telegram: "Telegram",
  phone: "Телефон",
  site: "Сайт",
  other: "Другое",
};

export const STATUS_LABELS: Record<OrderStatus, string> = {
  new: "Новый",
  confirmed: "Подтверждён",
  packed: "Собран",
  shipped: "Отправлен",
  handed: "Выдан",
  done: "Завершён",
  cancelled: "Отменён",
};

/** The way an order goes; «Отправлен» is skipped for pickup. */
export const STATUS_FLOW: OrderStatus[] = ["new", "confirmed", "packed", "shipped", "handed", "done"];

export const PAY_TERM_LABELS: Record<PayTerm, string> = {
  now: "оплачено сразу",
  on_delivery: "при получении",
  debt: "в долг",
  later: "оплатит позже",
};

export const DELIVERY_LABELS: Record<Delivery, string> = {
  pickup: "Самовывоз",
  courier: "Курьер",
  service: "Служба доставки",
};

/** Goods leave the point (stock is written off) when the order enters one of these. */
export function goodsLeft(status: OrderStatus): boolean {
  return status === "shipped" || status === "handed" || status === "done";
}

// ---------------------------------------------------------------------------
// The board and the list
// ---------------------------------------------------------------------------

export type OrderCardRow = {
  id: string;
  number: string;
  channel: OrderChannel;
  status: OrderStatus;
  customerName: string;
  customerVip: boolean;
  items: string;
  total: number;
  paid: number;
  due: number;
  payTerm: PayTerm;
  delivery: Delivery | null;
  deliveryText: string;
  pointName: string;
  managerName: string | null;
  createdAt: string;
  reserveUntil: string | null;
  /** Pieces not held for the order at its point (short). */
  short: number;
};

export type OrdersBoardData = {
  view: "board" | "list";
  columns: Array<{ status: OrderStatus; label: string; rows: OrderCardRow[]; count: number; sum: number }>;
  list: { rows: OrderCardRow[]; total: number; page: number; pageSize: number };
  summary: { today: number; todaySum: number; waiting: number; unpaid: number; reserved: number };
  filters: { query: string; channel: string; manager: string; status: string };
  managers: Array<{ id: string; name: string }>;
  unit: string;
  today: string;
  rights: { manage: boolean; ship: boolean; pay: boolean };
};

// ---------------------------------------------------------------------------
// The order card
// ---------------------------------------------------------------------------

export type OrderItemView = {
  id: string;
  variantId: string;
  productId: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  image: string | null;
  quantity: number;
  price: number;
  discount: number;
  amount: number;
  reserved: number;
  returned: number;
  /** Free at the order's point now (on hand − held for orders); null after the goods left. */
  free: number | null;
  /** A service: nothing is held for it and nothing can be short. */
  isService: boolean;
};

export type OrderPaymentView = {
  id: string;
  number: number;
  createdAt: string;
  method: string | null;
  amount: number;
  refund: boolean;
  cancelled: boolean;
  byName: string;
};

export type OrderEventView = { id: number; kind: string; text: string; authorName: string; createdAt: string };

export type OrderReturnView = {
  id: string;
  createdAt: string;
  amount: number;
  refunded: number;
  reason: string | null;
  byName: string;
  items: string;
};

export type OrderView = {
  id: string;
  number: string;
  channel: OrderChannel;
  status: OrderStatus;
  isSale: boolean;
  registerName: string | null;
  warehouseId: string;
  pointName: string;
  customer: { id: string; name: string; phone: string | null; vip: boolean; isRetail: boolean; purchases: number; spent: number; debt: number };
  items: OrderItemView[];
  itemsTotal: number;
  discount: number;
  deliveryCost: number;
  total: number;
  paid: number;
  returned: number;
  due: number;
  payTerm: PayTerm;
  delivery: Delivery | null;
  deliveryAddress: string | null;
  deliveryWhen: string | null;
  courier: string | null;
  comment: string | null;
  managerId: string | null;
  managerName: string | null;
  reserveUntil: string | null;
  flags: Array<{ kind: string; text: string }>;
  times: Partial<Record<OrderStatus, string>> & { created: string; synced: string | null };
  createdByName: string;
  payments: OrderPaymentView[];
  events: OrderEventView[];
  returns: OrderReturnView[];
  cancelReason: string | null;
};

export type OrderPageData = {
  order: OrderView;
  methods: Array<{ id: string; name: string; place: "cash" | "cashless" | "bank"; incomeOnly: boolean }>;
  unit: string;
  today: string;
  company: { name: string; phone: string | null };
  rights: { manage: boolean; ship: boolean; pay: boolean; customers: boolean };
};

// ---------------------------------------------------------------------------
// The order form
// ---------------------------------------------------------------------------

export type OrderLineInput = { variantId: string; quantity: number | string; price: number | string; discount?: number | string | null };

export type OrderInput = {
  id?: string | null;
  channel: string;
  customerId?: string | null;
  newCustomer?: { name: string; phone: string } | null;
  warehouseId: string;
  lines: OrderLineInput[];
  discount?: number | string | null;
  delivery: string;
  deliveryAddress?: string | null;
  deliveryWhen?: string | null;
  deliveryCost?: number | string | null;
  courier?: string | null;
  managerId?: string | null;
  comment?: string | null;
  payTerm: string;
  prepayment?: { amount: number | string; methodId: string } | null;
};

export type OrderVariantHit = {
  variantId: string;
  productId: string;
  name: string;
  variantLabel: string;
  sku: string;
  barcode: string | null;
  price: number;
  image: string | null;
  /** Free (on hand − held) at each point. */
  stock: Array<{ warehouseId: string; name: string; free: number }>;
  /** A service: no stock, sold at any point in any quantity. */
  isService: boolean;
  /** A service whose price is named at each sale: the price of the card is only a start. */
  priceAtSale: boolean;
};

export type OrderFormData = {
  order: (OrderInput & { number: string; status: OrderStatus }) | null;
  lines: Array<OrderVariantHit & { quantity: number; price: number; discount: number }>;
  customer: import("@/modules/customers/types").CustomerHit | null;
  points: Array<{ id: string; name: string; isMain: boolean }>;
  managers: Array<{ id: string; name: string }>;
  methods: Array<{ id: string; name: string; place: "cash" | "cashless" | "bank" }>;
  selfId: string;
  unit: string;
  rights: { pay: boolean; customers: boolean };
};

// ---------------------------------------------------------------------------
// «Продажи магазинов»
// ---------------------------------------------------------------------------

export type ShopSaleRow = {
  id: string;
  number: string;
  createdAt: string;
  syncedAt: string | null;
  pointName: string;
  registerName: string;
  sellerName: string | null;
  customerName: string;
  customerId: string;
  customerRetail: boolean;
  total: number;
  payments: string;
  due: number;
  returned: number;
  flags: Array<{ kind: string; text: string }>;
};

export type ShopSalesData = {
  period: "today" | "yesterday" | "week" | "month";
  register: string;
  registers: Array<{ id: string; name: string; pointName: string }>;
  rows: ShopSaleRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: { revenue: number; count: number; average: number; cash: number; cashless: number; debt: number; returned: number };
  offline: Array<{ name: string; lastSeenAt: string | null }>;
  unit: string;
};

export type FlagKind = "oversold" | "renumbered" | "big_discount" | "debt_retail" | "unknown_customer";
