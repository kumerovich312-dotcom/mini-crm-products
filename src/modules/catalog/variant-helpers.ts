// Product variant helpers shared by the server and the product card. Pure functions, no database access.
// The database enforces the shape of variants itself (migration 0005).

import { slugify } from "@/modules/catalog/category-tree";
import type { VariantOptions } from "@/types/database";

/** Characteristics a product's variants may differ by (size, colour, material). */
export const MAX_VARIANT_AXES = 3;
/** Variants one product may have in the card (the database allows up to 500). */
export const MAX_VARIANTS = 200;
export const MAX_OPTION_VALUE_LENGTH = 100;
export const MAX_SKU_LENGTH = 100;
/** numeric(14, 2) and numeric(14, 3) upper bounds. */
export const MAX_MONEY = 1e12;
export const MAX_QUANTITY = 1e11;

/** One variant row as the product card sends it. */
export type VariantRowInput = {
  /** Existing variant id; empty for a new one. */
  id?: string | null;
  options: VariantOptions;
  /** Empty: generated from the product SKU, e.g. ABC-00124-38 or ABC-00124-1 (company setting). */
  sku: string;
  /** Empty: the product's price. */
  price: string | number | null;
  stock: string | number;
  isActive: boolean;
  /** Empty: the shop's own barcode is given (kept when it already has one and the field is unchanged). */
  barcode?: string;
};

/** null or no axes: a simple product without variants. */
export type ProductVariantsInput = {
  /** Characteristic ids in display order. */
  axes: string[];
  rows: VariantRowInput[];
};

/** Same string for the same options whatever the key order. */
export function variantOptionsKey(options: VariantOptions): string {
  return JSON.stringify(
    Object.keys(options)
      .sort()
      .map((key) => [key, options[key]]),
  );
}

/** "38 / чёрный": values in axis order, then any other keys. */
export function variantLabel(options: VariantOptions, axisIds: string[]): string {
  const keys = Object.keys(options);
  const ordered = [...axisIds.filter((id) => id in options), ...keys.filter((key) => !axisIds.includes(key)).sort()];
  return ordered
    .map((id) => options[id])
    .filter(Boolean)
    .join(" / ");
}

/** Every combination of the chosen values: sizes 38, 39 × colours black, white → 4 options. */
export function combineVariantValues(axes: Array<{ id: string; values: string[] }>): VariantOptions[] {
  let combos: VariantOptions[] = [{}];
  for (const axis of axes) {
    const next: VariantOptions[] = [];
    for (const combo of combos) {
      for (const value of axis.values) next.push({ ...combo, [axis.id]: value });
    }
    combos = next;
  }
  return axes.length > 0 ? combos : [];
}

/** SKU ending for a variant: "38-CHERNYY". Empty when the values have no Latin letters or digits. */
export function variantSkuSuffix(options: VariantOptions, axisIds: string[]): string {
  return axisIds
    .map((id) => slugify(options[id] ?? "").toUpperCase())
    .filter(Boolean)
    .join("-");
}

/** Parses a quantity: "2", "1,5", 0.25. null when it is not a number ≥ 0 with at most 3 decimals. */
export function parseQuantity(value: unknown): number | null {
  const text = String(value ?? "").trim().replace(",", ".");
  if (text === "") return 0;
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0 || number >= MAX_QUANTITY) return null;
  return Math.abs(Math.round(number * 1000) - number * 1000) < 1e-6 ? number : null;
}

/** Parses money: "1500", "99,90". null when it is not a number ≥ 0 with at most 2 decimals. */
export function parseMoney(value: unknown): number | null {
  const text = String(value ?? "").trim().replace(",", ".");
  if (text === "") return 0;
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0 || number >= MAX_MONEY) return null;
  return Math.abs(Math.round(number * 100) - number * 100) < 1e-6 ? number : null;
}

/** "2", "1,5" — quantity without trailing zeros. */
export function formatQuantity(value: number): string {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
}

// ---------------------------------------------------------------------------
// Barcodes: EAN-13, EAN-8 or UPC-A with a correct check digit (same rule as catalog_barcode_ok()).
// An empty barcode means "the shop's own one": the database gives 20 + counter + check digit.
// ---------------------------------------------------------------------------

/** GTIN check digit for the digits without it. */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 1; i <= body.length; i += 1) {
    sum += Number(body[body.length - i]) * (i % 2 === 1 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** Barcode as typed or scanned, without spaces. */
export function cleanBarcode(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, "");
}

/** Why the barcode can't be used, or null. An empty value is fine (assigned automatically). */
export function barcodeProblem(code: string): string | null {
  if (code === "") return null;
  if (!/^\d+$/.test(code)) return "Штрих-код — только цифры.";
  if (![8, 12, 13].includes(code.length)) return "Штрих-код: 13 цифр (EAN-13), 8 (EAN-8) или 12 (UPC-A).";
  if (gtinCheckDigit(code.slice(0, -1)) !== Number(code[code.length - 1])) {
    return "В штрих-коде ошибка: не сходится последняя (контрольная) цифра.";
  }
  return null;
}
