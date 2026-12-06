// Pure helpers of the till: search, sums, receipt text. No browser storage or network here.

import { formatPhone } from "@/lib/phone";
import type { PosBootstrap, PosCustomer, PosMethod, PosProduct, PosReceipt, PosVariant } from "@/modules/pos/types";

import type { CartLine, TillReturn, TillSale } from "./store";

export const money2 = (value: number) => Math.round(value * 100) / 100;

const moneyFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
/** 8880 → «8 880», 441.97 → «441,97». */
export const fmt = (value: number) => moneyFormat.format(money2(value)).replace(/ /g, " ");

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
export const qty = (value: number) => quantityFormat.format(value);

/** «1 200», «1200,5», «1 200.50» → number; NaN when it is not a sum. */
export function parseSum(text: string): number {
  const clean = text.replace(/[\s ]/g, "").replace(",", ".");
  if (!clean) return Number.NaN;
  if (!/^\d+(\.\d{0,2})?$/.test(clean)) return Number.NaN;
  return Number(clean);
}

export const receiptNumber = (code: string, number: number) => `${code}-${String(number).padStart(4, "0")}`;

const normalize = (text: string) => text.toLowerCase().replaceAll("ё", "е");

export type SearchHit = { product: PosProduct; variants: Array<PosVariant & { match: boolean }> };

/** «nike 42»: products with every word; the variants with a word in their size, article or barcode are marked. */
export function searchProducts(products: PosProduct[], query: string, limit = 30): SearchHit[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits: SearchHit[] = [];
  for (const product of products) {
    if (!words.every((word) => product.search.includes(word))) continue;
    const variants = product.variants.map((variant) => {
      const own = normalize(`${variant.label} ${variant.sku} ${variant.barcode ?? ""}`);
      const parts = own.split(/[\s,·/]+/);
      return { ...variant, match: product.variants.length > 1 && words.some((word) => parts.includes(word) || (word.length >= 4 && own.includes(word))) };
    });
    hits.push({ product, variants });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** A scanned barcode or a typed article: the exact variant. */
export function findByCode(products: PosProduct[], code: string): { product: PosProduct; variant: PosVariant } | null {
  const text = code.trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  for (const product of products) {
    for (const variant of product.variants) {
      if (variant.barcode && variant.barcode === text) return { product, variant };
    }
  }
  for (const product of products) {
    for (const variant of product.variants) {
      if (variant.sku.toLowerCase() === lower) return { product, variant };
    }
  }
  return null;
}

export const lineGross = (line: CartLine) => money2(line.price * line.quantity);
export const lineAmount = (line: CartLine) => money2(line.price * line.quantity - line.discount);

export function cartTotals(lines: CartLine[], receiptDiscount: number) {
  const gross = money2(lines.reduce((sum, line) => sum + lineGross(line), 0));
  const lineDiscounts = money2(lines.reduce((sum, line) => sum + line.discount, 0));
  const items = money2(gross - lineDiscounts);
  const total = money2(Math.max(0, items - receiptDiscount));
  const discount = money2(lineDiscounts + receiptDiscount);
  const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);
  return { gross, items, total, discount, discountPercent: gross > 0 ? (discount / gross) * 100 : 0, pieces };
}

export function freeAt(variant: PosVariant, pointId: string) {
  return variant.stock[pointId] ?? 0;
}

/** Pieces of the variant at the other points (for «склад 3»). */
export function freeElsewhere(variant: PosVariant, pointId: string) {
  return Object.entries(variant.stock).reduce((sum, [id, value]) => (id === pointId ? sum : sum + Math.max(0, value)), 0);
}

export function searchCustomers(customers: PosCustomer[], query: string, limit = 8): PosCustomer[] {
  const text = normalize(query.trim());
  if (!text) return customers.slice(0, limit);
  const digits = text.replace(/\D/g, "");
  // «0555 12…» and «555 12…» both find +996 555 12…
  const local = digits.startsWith("0") ? digits.slice(1) : digits;
  return customers
    .filter((customer) => {
      if (normalize(customer.name).includes(text)) return true;
      if (local.length >= 3 && customer.phone) return customer.phone.replace(/\D/g, "").includes(local);
      return false;
    })
    .slice(0, limit);
}

export const timeText = (iso: string) =>
  new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bishkek" }).format(new Date(iso));

export const dateTimeText = (iso: string) =>
  new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bishkek" })
    .format(new Date(iso))
    .replace(",", "");

export const dayKey = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bishkek" }).format(new Date(iso));

export const initialsOf = (name: string) =>
  name
    .replace(/[«»"]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

/**
 * The till's two ways to pay: «Наличные» and «Безналичная оплата» (card, transfer, QR — one for the till).
 * Data saved by an older till has no forTill: the first cashless method then.
 */
export function tillMethods(methods: PosMethod[]): { cash: PosMethod | null; card: PosMethod | null } {
  const cash = methods.find((method) => method.place === "cash") ?? null;
  const card = methods.find((method) => method.forTill) ?? methods.find((method) => method.place === "cashless" && !method.incomeOnly) ?? null;
  return { cash, card };
}

/** 1 товар, 2 товара, 5 товаров. */
export function plural(count: number, one: string, few: string, many: string) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export function methodName(methods: PosMethod[], id: string) {
  return methods.find((method) => method.id === id)?.name ?? "оплата";
}

// ---------------------------------------------------------------------------
// Returns: the same sums as the system counts them, so the till can return without internet.
// ---------------------------------------------------------------------------

const qty3 = (value: number) => Math.round(value * 1000) / 1000;

/** A receipt line as the system writes it: the goods after the line discount. */
export const saleItemAmount = (item: { quantity: number; price: number; discount: number }) =>
  money2(money2(item.quantity * item.price) - item.discount);

/**
 * What each line cost the customer: the line after its own discount and its share of the receipt discount.
 * The last line takes the rounding, so the lines add up to the receipt exactly (as in the system).
 */
export function receiptLineNets(amounts: number[], discount: number): number[] {
  const itemsTotal = amounts.reduce((sum, amount) => sum + amount, 0);
  let left = discount;
  return amounts.map((amount, index) => {
    const share =
      index === amounts.length - 1 ? Math.min(left, amount) : Math.min(left, money2(itemsTotal > 0 ? (amount / itemsTotal) * discount : 0));
    left = money2(left - share);
    return money2(amount - share);
  });
}

/** «Т1-0015», «т1 15» or just «15» for this till → its receipt on this computer (the printed number first). */
export function findLocalSale(sales: TillSale[], text: string, code: string): TillSale | null {
  const match = /^(?:([А-ЯЁA-Z][А-ЯЁA-Z0-9]{0,3})-?)?0*(\d{1,8})$/.exec(text.trim().toUpperCase().replace(/\s+/g, ""));
  if (!match || (match[1] && match[1] !== code.toUpperCase())) return null;
  const wanted = receiptNumber(code, Number(match[2]));
  return sales.find((entry) => entry.numberText === wanted) ?? sales.find((entry) => entry.serverNumber === wanted) ?? null;
}

export type ReturnLine = {
  /** The place in the receipt: 1, 2, … */
  position: number;
  orderItemId: string | null;
  variantId: string;
  name: string;
  label: string | null;
  quantity: number;
  returned: number;
  /** What the whole line cost the customer and how much of it was already given back. */
  net: number;
  returnedMoney: number;
};

/** A receipt to return goods from: found in the system, or on this computer (also without internet). */
export type ReturnSource = {
  kind: "server" | "local";
  orderId: string | null;
  sale: TillSale | null;
  number: string;
  soldAt: string;
  customerName: string;
  total: number;
  /** Money that can still be handed back: paid minus already returned. */
  canRefund: number;
  lines: ReturnLine[];
};

const usedReturns = (returns: TillReturn[], sale: TillSale) => returns.filter((entry) => entry.saleId === sale.id && entry.state !== "error");

/** A receipt of this till as the till knows it: what was paid and what its own returns already gave back. */
export function localReturnSource(sale: TillSale, returns: TillReturn[]): ReturnSource {
  const amounts = sale.sale.items.map(saleItemAmount);
  const nets = receiptLineNets(amounts, sale.sale.discount);
  const done = usedReturns(returns, sale);
  const paid = sale.sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
  const refunded = done.reduce((sum, entry) => sum + entry.refunded, 0);
  return {
    kind: "local",
    orderId: null,
    sale,
    number: sale.serverNumber ?? sale.numberText,
    soldAt: sale.sale.soldAt,
    customerName: sale.customerName,
    total: sale.total,
    canRefund: Math.max(0, money2(paid - refunded)),
    lines: sale.sale.items.map((item, index) => {
      const position = index + 1;
      let returned = 0;
      let returnedMoney = 0;
      for (const entry of done) {
        for (const line of entry.lines) {
          if (line.position !== position) continue;
          returned += line.quantity;
          returnedMoney += line.amount;
        }
      }
      return {
        position,
        orderItemId: null,
        variantId: item.variantId,
        name: item.name,
        label: item.label,
        quantity: item.quantity,
        returned: qty3(returned),
        net: nets[index],
        returnedMoney: money2(returnedMoney),
      };
    }),
  };
}

/** A receipt the system found: it already counts every return, here and at other tills. */
export function serverReturnSource(receipt: PosReceipt, sale: TillSale | null): ReturnSource {
  return {
    kind: "server",
    orderId: receipt.orderId,
    sale,
    number: receipt.number,
    soldAt: receipt.soldAt,
    customerName: receipt.customerName,
    total: receipt.total,
    canRefund: Math.max(0, receipt.paidNet),
    lines: receipt.lines.map((line, index) => ({
      position: index + 1,
      orderItemId: line.orderItemId,
      variantId: line.variantId,
      name: line.name,
      label: line.label,
      quantity: line.quantity,
      returned: line.returned,
      net: money2(line.unitPaid * line.quantity),
      returnedMoney: money2(line.unitPaid * line.returned),
    })),
  };
}

/** What these pieces of the line give back; the last pieces take what is left of the line. */
export function returnLineAmount(line: ReturnLine, quantity: number): number {
  const last = Math.abs(qty3(line.returned + quantity) - line.quantity) < 1e-9;
  const amount = last ? money2(line.net - line.returnedMoney) : money2((line.net * quantity) / line.quantity);
  return Math.max(0, amount);
}

/** The receipt as plain text: for WhatsApp. */
export function receiptText(record: TillSale, data: PosBootstrap): string {
  const { sale } = record;
  const unit = data.company.unit;
  const lines = [
    `${data.company.name}`,
    `Товарный чек № ${record.serverNumber ?? record.numberText} от ${dateTimeText(sale.soldAt)}`,
    "",
    ...sale.items.map(
      (item) =>
        `${item.name}${item.label ? `, ${item.label}` : ""} — ${qty(item.quantity)} × ${fmt(item.price)}${item.discount > 0 ? `, скидка ${fmt(item.discount)}` : ""} = ${fmt(item.price * item.quantity - item.discount)}`,
    ),
  ];
  if (sale.discount > 0) lines.push(`Скидка на чек: ${fmt(sale.discount)}`);
  lines.push("", `Итого: ${fmt(record.total)} ${unit}`);
  for (const payment of sale.payments) lines.push(`${methodName(data.methods, payment.methodId)}: ${fmt(payment.amount)}`);
  const debt = money2(record.total - sale.payments.reduce((sum, payment) => sum + payment.amount, 0));
  if (debt > 0) lines.push(`В долг: ${fmt(debt)} ${unit}`);
  lines.push("", `${data.register.pointName}${data.register.pointPhone ? ` · ${formatPhone(data.register.pointPhone)}` : ""}`, "Спасибо за покупку!");
  return lines.join("\n");
}
