import { NO_CATEGORY } from "@/modules/catalog/category-tree";
import type {
  ProductFieldFilter,
  ProductSearchFilters,
  ProductStockFilter,
  ProductTextsFilter,
} from "@/modules/catalog/product-search";
import { MAX_SEARCH_QUERY_LENGTH } from "@/modules/catalog/search-limits";
import { ActionError } from "@/server/context";
import type { ProductStatus } from "@/types/database";

// Filters of the products list as the page sends them, and their check on the server.
// Shared by the list, export, labels and bulk actions, so "all by the filter" means the same list.

/** Filters of the products list, as the page sends them. */
export type ProductsListFilters = {
  query?: string;
  /** A category id (with its subcategories), or NO_CATEGORY for products without one. */
  categoryId?: string;
  status?: string;
  /** "goods" or "service"; empty — both. */
  kind?: string;
  /** in_stock: more than 3; low_stock: at the minimum (or 1–3 without one); out_of_stock: none. */
  stock?: string;
  priceMin?: number | null;
  priceMax?: number | null;
  /** Characteristic values (sizes, colours…): one of the values per characteristic. */
  fields?: ProductFieldFilter[];
  /** ai_unchecked: «✦ ИИ · проверить»; empty: the short or the full description is not written. */
  texts?: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: ProductStatus[] = ["active", "hidden", "out_of_stock", "draft"];
const STOCK_FILTERS: Record<string, ProductStockFilter> = { in_stock: "plenty", low_stock: "low", out_of_stock: "none" };
const TEXTS_FILTERS: ProductTextsFilter[] = ["ai_unchecked", "empty"];

function cleanPrice(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0) throw new ActionError("Цена в фильтре должна быть числом не меньше нуля.");
  return price;
}

/** The page's filters, checked: they come from the browser. */
export function cleanProductFilters(input: ProductsListFilters | undefined): ProductSearchFilters {
  const filters = input ?? {};
  const rawCategoryId = String(filters.categoryId ?? "").trim();
  const withoutCategory = rawCategoryId === NO_CATEGORY;
  const categoryId = withoutCategory ? "" : rawCategoryId;
  if (categoryId && !UUID_PATTERN.test(categoryId)) throw new ActionError("Категория не найдена.");
  const status = String(filters.status ?? "");
  const stock = String(filters.stock ?? "");
  const texts = String(filters.texts ?? "");
  const fields = Array.isArray(filters.fields) ? filters.fields.slice(0, 10) : [];

  return {
    query: String(filters.query ?? "").slice(0, MAX_SEARCH_QUERY_LENGTH),
    categoryId: categoryId || null,
    withoutCategory,
    statuses: STATUSES.includes(status as ProductStatus) ? [status as ProductStatus] : null,
    kind: filters.kind === "goods" || filters.kind === "service" ? filters.kind : null,
    stock: STOCK_FILTERS[stock] ?? null,
    texts: TEXTS_FILTERS.includes(texts as ProductTextsFilter) ? (texts as ProductTextsFilter) : null,
    priceMin: cleanPrice(filters.priceMin),
    priceMax: cleanPrice(filters.priceMax),
    fields: fields.map((field) => {
      const fieldId = String(field?.fieldId ?? "");
      if (!UUID_PATTERN.test(fieldId)) throw new ActionError("Характеристика не найдена.");
      const values = Array.isArray(field.values) ? field.values : [];
      return { fieldId, values: values.slice(0, 50).map((value) => String(value).slice(0, 200)) };
    }),
  };
}
