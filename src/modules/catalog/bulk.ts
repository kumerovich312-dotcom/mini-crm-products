import type { ProductsListFilters } from "@/modules/catalog/product-filters";

// Bulk actions in the products list: what is chosen, limits and the price rule.
// Pure: shared by the page (previews) and bulk.actions.ts (the change itself).

/** Products of one bulk action. Bigger lists: narrow them with the filters. */
export const MAX_BULK_PRODUCTS = 10_000;
/** Words added to the keywords of many products at once. */
export const MAX_BULK_KEYWORDS = 20;
export const MAX_KEYWORD_LENGTH = 60;

/**
 * Ticked rows (ids), or every product of the list as filtered now. `expected` is how many the page
 * showed: if the list has changed since, the server says so instead of acting on other products.
 */
export type BulkSelection =
  | { kind: "ids"; ids: string[] }
  | { kind: "filter"; filters: ProductsListFilters; expected: number };

export type BulkResult = {
  /** Products changed. */
  changed: number;
  /** Products left as they were, and why, e.g. «уже в этой категории». */
  skipped: Array<{ reason: string; count: number; examples: string[] }>;
};

export type BulkStatus = "active" | "draft" | "hidden";

export const BULK_STATUS_LABELS: Record<BulkStatus, string> = {
  active: "Активен",
  draft: "Черновик",
  hidden: "Скрыт",
};

/** percent: +10 is 10% more; amount: −200 is 200 less; set: the new price itself. */
export type PriceChangeMode = "percent" | "amount" | "set";
/** Round the new price to whole som, to tens, to hundreds, or keep the tiyin. */
export type PriceRounding = "0.01" | "1" | "10" | "100";

export type PriceChange = { mode: PriceChangeMode; value: number; rounding: PriceRounding };

export const PRICE_ROUNDING_LABELS: Record<PriceRounding, string> = {
  "1": "до сома",
  "10": "до 10 сом",
  "100": "до 100 сом",
  "0.01": "без округления",
};

/** The new price by the rule; null when it would be below zero. Same formula as the server's SQL. */
export function applyPriceChange(price: number, change: PriceChange): number | null {
  const raw =
    change.mode === "percent" ? price * (1 + change.value / 100) : change.mode === "amount" ? price + change.value : change.value;
  const step = Number(change.rounding);
  const rounded = Math.round(raw / step) * step;
  const result = Math.round(rounded * 100) / 100;
  return result < 0 ? null : result;
}

/** "+10%", "−200 сом", "= 1 500 сом" for the log and the buttons. */
export function priceChangeLabel(change: PriceChange) {
  const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Math.abs(change.value));
  if (change.mode === "set") return `= ${number} сом`;
  const sign = change.value < 0 ? "−" : "+";
  return change.mode === "percent" ? `${sign}${number}%` : `${sign}${number} сом`;
}
