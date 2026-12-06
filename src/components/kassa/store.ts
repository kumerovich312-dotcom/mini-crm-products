// The till's own storage in the browser (IndexedDB): the key of this computer, the downloaded goods,
// cashiers who logged in here, every receipt and return made here and the parked carts. It survives without internet.

import type { PosBootstrap, PosCashier, PosReturnInput, PosSale } from "@/modules/pos/types";

const DB_NAME = "kassa";
// 2: returns made here (also without internet).
const DB_VERSION = 2;

type StoreName = "kv" | "sales" | "parked" | "returns";

/** A receipt made on this computer. `state`: waits to be sent, is in the system, or the system refused it. */
export type TillSale = {
  id: string;
  sale: PosSale;
  /** «Т1-0015» as printed; the system may give another number if this one was taken. */
  numberText: string;
  serverNumber: string | null;
  state: "pending" | "sent" | "error";
  error: string | null;
  sentAt: string | null;
  total: number;
  change: number;
  customerName: string;
  customerPhone: string | null;
};

/** Goods brought back at this till. Made without internet it waits here and goes like a receipt. */
export type TillReturn = {
  id: string;
  /** What goes to the system: the same body every time, the system writes it once. */
  input: PosReturnInput;
  /** The receipt of this computer it was made by (if it is one of them). */
  saleId: string | null;
  receiptNumber: string;
  returnedAt: string;
  sellerName: string;
  customerName: string;
  /** The lines given back, by their place in the receipt. */
  lines: Array<{ position: number; variantId: string; name: string; label: string | null; quantity: number; amount: number }>;
  /** What the goods cost in the receipt, and how much of it was handed back in money (the rest lowers the debt). */
  amount: number;
  refunded: number;
  methodId: string | null;
  state: "pending" | "sent" | "error";
  error: string | null;
  sentAt: string | null;
};

export type ParkedCart = {
  id: string;
  parkedAt: string;
  sellerName: string;
  customer: TillCustomerChoice;
  lines: CartLine[];
  receiptDiscount: number;
};

export type CartLine = {
  key: string;
  variantId: string;
  productId: string;
  name: string;
  label: string;
  sku: string;
  image: string | null;
  price: number;
  quantity: number;
  /** Discount on the line, in money. */
  discount: number;
  /** A service: no stock behind the line. */
  service?: boolean;
  /** The cashier typed the price and may change it. */
  priceAtSale?: boolean;
};

export type TillCustomerChoice =
  | { kind: "retail" }
  | { kind: "existing"; id: string; name: string; phone: string | null; debt: number }
  | { kind: "new"; id: string; name: string; phone: string };

export type TillDevice = { token: string; registerId: string; boundAt: string };

/** What lets a cashier in without internet: a slow hash of the password, never the password. */
export type CashierVerifier = { login: string; salt: string; hash: string; cashier: PosCashier; savedAt: string };

export type KvValues = {
  device: TillDevice;
  data: PosBootstrap;
  /** The cashier at the till now. */
  session: PosCashier;
  /** The sale being made: survives a reload of the page. */
  cart: { customer: TillCustomerChoice; lines: CartLine[]; receiptDiscount: number };
  cashiers: Record<string, CashierVerifier>;
  /** The highest receipt number this computer gave. */
  localLast: number;
  lastSyncAt: string;
};

let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        if (!db.objectStoreNames.contains("sales")) db.createObjectStore("sales", { keyPath: "id" });
        if (!db.objectStoreNames.contains("parked")) db.createObjectStore("parked", { keyPath: "id" });
        if (!db.objectStoreNames.contains("returns")) db.createObjectStore("returns", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    });
  }
  return opening;
}

async function run<T>(name: StoreName, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(name, mode);
    const request = work(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result as T);
    transaction.onerror = () => reject(transaction.error ?? request.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export const kvGet = <K extends keyof KvValues>(key: K) => run<KvValues[K] | undefined>("kv", "readonly", (store) => store.get(key));
export const kvSet = <K extends keyof KvValues>(key: K, value: KvValues[K]) => run<IDBValidKey>("kv", "readwrite", (store) => store.put(value, key));
export const kvDelete = (key: keyof KvValues) => run<undefined>("kv", "readwrite", (store) => store.delete(key));

export const allSales = () => run<TillSale[]>("sales", "readonly", (store) => store.getAll());
export const putSale = (sale: TillSale) => run<IDBValidKey>("sales", "readwrite", (store) => store.put(sale));

export const allReturns = () => run<TillReturn[]>("returns", "readonly", (store) => store.getAll());
export const putReturn = (entry: TillReturn) => run<IDBValidKey>("returns", "readwrite", (store) => store.put(entry));

export const allParked = () => run<ParkedCart[]>("parked", "readonly", (store) => store.getAll());
export const putParked = (cart: ParkedCart) => run<IDBValidKey>("parked", "readwrite", (store) => store.put(cart));
export const deleteParked = (id: string) => run<undefined>("parked", "readwrite", (store) => store.delete(id));

/** How long sent receipts and returns stay on the till: a return without internet finds receipts of these days. */
export const KEEP_DAYS = 45;

/** Receipts and returns sent long ago are not needed on the till: keep the last 45 days. */
export async function pruneSales(now = Date.now()) {
  const limit = now - KEEP_DAYS * 86_400_000;
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(["sales", "returns"], "readwrite");
    const sales = transaction.objectStore("sales").openCursor();
    sales.onsuccess = () => {
      const cursor = sales.result;
      if (!cursor) return;
      const value = cursor.value as TillSale;
      if (value.state === "sent" && Date.parse(value.sale.soldAt) < limit) cursor.delete();
      cursor.continue();
    };
    const returns = transaction.objectStore("returns").openCursor();
    returns.onsuccess = () => {
      const cursor = returns.result;
      if (!cursor) return;
      const value = cursor.value as TillReturn;
      if (value.state === "sent" && Date.parse(value.returnedAt) < limit) cursor.delete();
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

/** A random id; `crypto.randomUUID` needs https, the fallback does not. */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
