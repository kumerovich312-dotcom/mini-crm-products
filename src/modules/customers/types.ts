// Types and labels of the customers module that the browser may import too (no database code here).

export type CustomerSource = "shop" | "whatsapp" | "instagram" | "telegram" | "phone" | "site" | "other";

export const CUSTOMER_SOURCES: CustomerSource[] = ["shop", "whatsapp", "instagram", "telegram", "phone", "site", "other"];

export const CUSTOMER_SOURCE_LABELS: Record<CustomerSource, string> = {
  shop: "Магазин",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  telegram: "Telegram",
  phone: "Телефон",
  site: "Сайт",
  other: "Другое",
};

export type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  vip: boolean;
  isRetail: boolean;
  source: CustomerSource | null;
  /** Purchases: till sales and online orders that were not cancelled. */
  purchases: number;
  spent: number;
  lastAt: string | null;
  /** What the customer owes (below zero — we owe them). */
  debt: number;
  managerName: string | null;
  openOrders: number;
};

export type CustomerFilter = "all" | "debt" | "vip" | "tasks";

export type CustomersPageData = {
  rows: CustomerRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<CustomerFilter, number>;
  totalDebt: number;
  unit: string;
  rights: { manage: boolean; orders: boolean };
};

export type CustomerOrderRow = {
  id: string;
  /** «№ 0231» or «Т1-0015». */
  number: string;
  isSale: boolean;
  date: string;
  channel: string;
  items: string;
  total: number;
  status: string;
  paid: number;
  due: number;
  returned: number;
};

export type CustomerPaymentRow = {
  id: string;
  number: number;
  date: string;
  orderNumber: string;
  orderId: string;
  method: string | null;
  amount: number;
  refund: boolean;
  cancelled: boolean;
};

export type CustomerTask = {
  id: string;
  text: string;
  dueOn: string | null;
  assigneeName: string | null;
  doneAt: string | null;
  doneByName: string | null;
  createdByName: string;
};

export type CustomerAddress = { id: string; address: string; label: string | null };

export type CustomerCard = {
  id: string;
  name: string;
  phone: string | null;
  instagram: string | null;
  telegram: string | null;
  birthday: string | null;
  note: string | null;
  vip: boolean;
  isRetail: boolean;
  source: CustomerSource | null;
  managerId: string | null;
  managerName: string | null;
  createdAt: string;
  addresses: CustomerAddress[];
  stats: { purchases: number; spent: number; average: number; lastAt: string | null; debt: number; openOrders: number };
  orders: CustomerOrderRow[];
  ordersTotal: number;
  payments: CustomerPaymentRow[];
  tasks: CustomerTask[];
  managers: Array<{ id: string; name: string }>;
  unit: string;
  today: string;
  rights: { manage: boolean; orders: boolean; createOrder: boolean };
};

export type CustomerInput = {
  id?: string | null;
  name: string;
  phone: string;
  instagram?: string | null;
  telegram?: string | null;
  birthday?: string | null;
  vip?: boolean;
  source?: string | null;
  managerId?: string | null;
  addresses?: Array<{ address: string; label?: string | null }>;
};

/** A customer to pick in an order form or at the till. */
export type CustomerHit = {
  id: string;
  name: string;
  phone: string | null;
  vip: boolean;
  isRetail: boolean;
  purchases: number;
  spent: number;
  lastAt: string | null;
  debt: number;
  addresses: CustomerAddress[];
};
