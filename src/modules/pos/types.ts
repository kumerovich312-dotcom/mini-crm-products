// What the till app and the server exchange (the /api/pos/* routes). Shared by the browser and the server:
// no database code here.

/** One variant as the till sees it. `stock` — free pieces (on hand − held for orders) per point id. */
export type PosVariant = {
  id: string;
  label: string;
  sku: string;
  barcode: string | null;
  price: number;
  stock: Record<string, number>;
};

export type PosProduct = {
  id: string;
  name: string;
  sku: string;
  image: string | null;
  /** Its category (the catalog of the till groups goods by it); null — without one. */
  categoryId: string | null;
  /** Lower-case words to search by: name, article, barcodes, category, options. */
  search: string;
  variants: PosVariant[];
  /** A service: no stock, one variant. Absent for goods and in data saved by an older till. */
  service?: boolean;
  /** Services: the cashier types the price at each sale; the variant's price is only a start. */
  priceAtSale?: boolean;
};

export type PosCustomer = {
  id: string;
  name: string;
  phone: string | null;
  vip: boolean;
  purchases: number;
  lastAt: string | null;
  debt: number;
};

export type PosMethod = {
  id: string;
  name: string;
  place: "cash" | "cashless";
  incomeOnly: boolean;
  /** «Безналичная оплата» of the till: the one cashless way the cashier picks. */
  forTill: boolean;
};

/** What the customer display shows besides the receipt: the shop's payment QR (one for the whole company). */
export type PosDisplay = { qr: string | null };

/** A category of the till's catalog; the tree is up to three levels. */
export type PosCategory = { id: string; name: string; parentId: string | null };

export type PosRegisterInfo = {
  id: string;
  code: string;
  name: string;
  warehouseId: string;
  pointName: string;
  pointAddress: string | null;
  pointPhone: string | null;
  /** The highest receipt number the system has from this till. */
  lastNumber: number;
};

export type PosShift = {
  /** The point's desk works by shifts: selling needs an open one. */
  required: boolean;
  open: { id: string; openedAt: string; openedByName: string; openingCounted: number } | null;
  /** Cash the books say is in the point's desk now (receipts not yet sent are not in it). */
  cash: number;
};

export type PosBootstrap = {
  /** Changes when goods, prices, stock, customers or methods change; the till asks again with it. */
  version: string;
  serverTime: string;
  company: { name: string; currency: string; unit: string; logo?: string | null };
  register: PosRegisterInfo;
  points: Array<{ id: string; name: string }>;
  products: PosProduct[];
  /** Active categories in the order of the catalog. Absent in data saved by an older till. */
  categories?: PosCategory[];
  customers: PosCustomer[];
  retailCustomerId: string;
  methods: PosMethod[];
  shift: PosShift;
  /** The customer display of the shop. Absent in data saved by an older till. */
  display?: PosDisplay;
  /** Discount above this percent needs the «Большие скидки» right. */
  maxDiscountPercent: number;
};

/** A cashier as the till knows them after an online login. */
export type PosCashier = {
  userId: string;
  name: string;
  login: string;
  rights: { sell: boolean; return: boolean; discount: boolean };
};

export type PosSaleItem = {
  variantId: string;
  quantity: number;
  price: number;
  /** Discount on the line, in money. */
  discount: number;
  name: string;
  label: string | null;
  sku: string | null;
};

export type PosSaleCustomer =
  | { kind: "retail" }
  | { kind: "existing"; id: string; name: string }
  | { kind: "new"; id: string; name: string; phone: string };

export type PosSale = {
  /** The device's id of the sale: sent twice — written once. */
  id: string;
  number: number;
  soldAt: string;
  sellerId: string;
  sellerName: string;
  customer: PosSaleCustomer;
  items: PosSaleItem[];
  /** Discount on the whole receipt, in money. */
  discount: number;
  /** What was paid by each method; the rest of the total is the customer's debt. */
  payments: Array<{ methodId: string; amount: number }>;
  /** Cash handed over (for the change on the receipt). */
  cashGiven: number | null;
};

export type PosSyncResult = {
  results: Array<{ id: string; status: "ok" | "duplicate" | "error"; number?: string; error?: string }>;
  lastNumber: number;
};

export type PosReceiptLine = {
  orderItemId: string;
  variantId: string;
  name: string;
  label: string | null;
  quantity: number;
  returned: number;
  price: number;
  /** What one piece cost the customer after all discounts. */
  unitPaid: number;
};

export type PosReceipt = {
  orderId: string;
  number: string;
  soldAt: string;
  customerName: string;
  total: number;
  paidNet: number;
  lines: PosReceiptLine[];
};

/** What the system did with a return: the sum of the goods and the money given back (the rest lowered the debt). */
export type PosReturnAnswer = { returnId: string; amount: number; refunded: number; number: string; duplicate: boolean };

export type PosReturnItem = {
  /** The line by its id in the system… */
  orderItemId?: string | null;
  /** …or by its place in a receipt of this till (1, 2, …) with its goods: the till may not know the ids yet. */
  position?: number | null;
  variantId?: string | null;
  quantity: number;
};

export type PosReturnInput = {
  /** The device's id of the return: sent twice — written once. */
  id: string;
  /** The receipt as the system found it… */
  orderId?: string | null;
  /** …or a receipt of this till by the device's id of the sale (a return made without internet). */
  deviceSaleId?: string | null;
  sellerId: string;
  items: PosReturnItem[];
  methodId: string | null;
  reason: string;
  /** When the return was made at the till: one made without internet arrives later. */
  returnedAt?: string | null;
  /** The money the till already handed back: the system gives back no more than this. */
  refund?: number | null;
};
