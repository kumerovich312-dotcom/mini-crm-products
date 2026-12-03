// Pure helpers of the till: search, sums, receipt text. No browser storage or network here.

import { formatPhone } from "@/lib/phone";
import type { PosBootstrap, PosCustomer, PosMethod, PosProduct, PosVariant } from "@/modules/pos/types";

import type { CartLine, TillSale } from "./store";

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

/** The order of quick payment buttons: cash first, then as the company sorted them. */
export function quickMethods(methods: PosMethod[], count = 4) {
  const cash = methods.filter((method) => method.place === "cash");
  const rest = methods.filter((method) => method.place !== "cash");
  return [...cash, ...rest].slice(0, count);
}

export function methodName(methods: PosMethod[], id: string) {
  return methods.find((method) => method.id === id)?.name ?? "оплата";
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
