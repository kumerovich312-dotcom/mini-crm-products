import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { MAX_SEARCH_QUERY_LENGTH } from "@/modules/catalog/search-limits";
import type { ProductKind, ProductStatus } from "@/types/database";

// One product search for the dashboard list, the export, label printing and the public API.
// Words, typos, synonyms, SKU and barcode are matched by catalog_search_products() (migration 0009);
// filters, order and pages are added here.

export type ProductStockFilter = "available" | "plenty" | "low" | "none";

/** ai_unchecked: «✦ ИИ · проверить»; empty: no short or no full description. */
export type ProductTextsFilter = "ai_unchecked" | "empty";

export type ProductFieldFilter = {
  fieldId: string;
  /** Any of these values (a size 41 or 42). */
  values: string[];
};

export type ProductSearchFilters = {
  /** Words, SKU or barcode. */
  query?: string | null;
  /** The category with its subcategories. */
  categoryId?: string | null;
  /** Only products without a category (their category was deleted, or none was set). */
  withoutCategory?: boolean;
  /** Categories whose name or code contains this text, with their subcategories (API and bot). */
  categoryText?: string | null;
  statuses?: ProductStatus[] | null;
  /** Only goods or only services; empty — both. */
  kind?: ProductKind | null;
  /**
   * About goods: a service has no stock, so it counts as available and never as plenty, low or out.
   * available: > 0; plenty: > 3; low: at a variant's minimum, or 1–3 without minimums (stock_product_is_low); none: 0. */
  stock?: ProductStockFilter | null;
  /** Only what the bot and the public API may show: active, shown to the API, in stock. */
  publicOnly?: boolean;
  priceMin?: number | null;
  priceMax?: number | null;
  /** Characteristic values: a product matches when a variant or the product itself has one. */
  fields?: ProductFieldFilter[] | null;
  texts?: ProductTextsFilter | null;
  /** Exact SKU of the product or of a variant on sale. */
  sku?: string | null;
  /** Exact barcode of the product or of a variant on sale. */
  barcode?: string | null;
  /** Price and characteristic filters count only variants in stock ("size 42 in stock"). */
  variantsInStock?: boolean;
};

export type ProductSearchOptions = {
  limit: number;
  offset?: number;
  /** Without a search query: newest changes first, or by name. With one: by relevance. */
  order?: "updated" | "name";
  /** Products in stock before those without stock. */
  inStockFirst?: boolean;
};

export type ProductSearchResult = {
  ids: string[];
  total: number;
  /** No product has every word of the query: these match only some of them. */
  partial: boolean;
};

const MAX_FIELD_FILTERS = 10;
const MAX_FIELD_VALUES = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The same form as catalog_search_normalize(): lower case, "ё" as "е", trimmed. */
export function normalizeSearchText(value: string) {
  return value.trim().toLowerCase().replaceAll("ё", "е");
}

function finiteOrNull(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Ids of the products matching the filters, one page of them, and how many there are in all. */
export async function searchProductIds(
  companyId: string,
  filters: ProductSearchFilters,
  options: ProductSearchOptions,
  db: Pool | PoolClient = getPool(),
): Promise<ProductSearchResult> {
  const params: unknown[] = [companyId];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where = ["p.company_id = $1"];

  if (filters.categoryId) {
    if (!UUID_RE.test(filters.categoryId)) return { ids: [], total: 0, partial: false };
    where.push(`p.category_id in (select catalog_category_subtree($1, array[${add(filters.categoryId)}::uuid]))`);
  }
  if (filters.withoutCategory) where.push("p.category_id is null");
  const categoryText = normalizeSearchText(filters.categoryText ?? "");
  if (categoryText) {
    where.push(
      `p.category_id in (select catalog_category_subtree($1, array(
         select c.id from categories c
         where c.company_id = $1
           and (position(${add(categoryText)} in catalog_search_normalize(c.name)) > 0 or c.code = ${add(categoryText)}))))`,
    );
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`p.status = any(${add(filters.statuses)}::text[])`);
  }
  const sku = normalizeSearchText(filters.sku ?? "");
  if (sku) {
    const value = add(sku);
    where.push(
      `(lower(p.sku) = ${value} or exists (
         select 1 from product_variants v
         where v.company_id = $1 and v.product_id = p.id and v.is_active and lower(v.sku) = ${value}))`,
    );
  }
  const barcode = (filters.barcode ?? "").replace(/\s+/g, "");
  if (barcode) {
    where.push(
      `exists (
         select 1 from product_variants v
         where v.company_id = $1 and v.product_id = p.id
           and (v.is_active or v.options = '{}'::jsonb) and v.barcode = ${add(barcode)})`,
    );
  }
  if (filters.kind === "goods" || filters.kind === "service") where.push(`p.kind = ${add(filters.kind)}`);
  if (filters.publicOnly) {
    where.push("p.status = 'active' and p.is_visible_in_api and (p.stock > 0 or p.kind = 'service')");
  }
  if (filters.texts === "ai_unchecked") where.push("p.ai_unchecked_at is not null");
  if (filters.texts === "empty") {
    where.push("(coalesce(btrim(p.short_description), '') = '' or coalesce(btrim(p.description), '') = '')");
  }
  switch (filters.stock) {
    case "available":
      where.push("(p.stock > 0 or p.kind = 'service')");
      break;
    case "plenty":
      where.push("p.stock > 3");
      break;
    case "low":
      where.push("stock_product_is_low(p.company_id, p.id, p.stock)");
      break;
    case "none":
      where.push("p.stock <= 0 and p.kind = 'goods'");
      break;
  }

  // Price, size, colour…: one variant has to fit them all (size 42 at this price).
  const variantConditions: string[] = [];
  const priceMin = finiteOrNull(filters.priceMin);
  const priceMax = finiteOrNull(filters.priceMax);
  if (priceMin !== null) variantConditions.push(`coalesce(v.price, p.price) >= ${add(priceMin)}`);
  if (priceMax !== null) variantConditions.push(`coalesce(v.price, p.price) <= ${add(priceMax)}`);
  for (const field of (filters.fields ?? []).slice(0, MAX_FIELD_FILTERS)) {
    if (!UUID_RE.test(field.fieldId)) return { ids: [], total: 0, partial: false };
    const values = [...new Set(field.values.map(normalizeSearchText).filter(Boolean))].slice(0, MAX_FIELD_VALUES);
    if (values.length === 0) continue;
    const fieldId = add(field.fieldId);
    const list = add(values);
    variantConditions.push(
      `(catalog_search_normalize(v.options ->> ${fieldId}) = any(${list}::text[])
        or exists (
          select 1 from product_custom_values cv
          where cv.company_id = $1 and cv.product_id = p.id and cv.custom_field_id = ${fieldId}::uuid
            and catalog_search_normalize(coalesce(cv.value_text, trim_scale(cv.value_number)::text)) = any(${list}::text[])
            -- Values of a characteristic the category doesn't have are kept hidden.
            and cv.custom_field_id in (select catalog_category_field_ids($1, p.category_id))))`,
    );
  }
  if (variantConditions.length > 0) {
    if (filters.variantsInStock) variantConditions.push("(v.stock > 0 or p.kind = 'service')");
    where.push(
      `exists (
         select 1 from product_variants v
         where v.company_id = $1 and v.product_id = p.id and (v.is_active or v.options = '{}'::jsonb)
           and ${variantConditions.join(" and ")})`,
    );
  }

  const query = (filters.query ?? "").trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
  const stockOrder = options.inStockFirst ? "(p.stock > 0 or p.kind = 'service') desc, " : "";
  const limit = add(Math.max(1, Math.floor(options.limit)));
  const offset = add(Math.max(0, Math.floor(options.offset ?? 0)));

  if (!query) {
    const order = options.order === "name" ? "p.name, p.id" : "p.updated_at desc, p.id";
    const result = await db.query<{ id: string; total: number }>(
      `select p.id, count(*) over () as total
       from products p
       where ${where.join(" and ")}
       order by ${stockOrder}${order}
       limit ${limit} offset ${offset}`,
      params,
    );
    return { ids: result.rows.map((row) => row.id), total: Number(result.rows[0]?.total ?? 0), partial: false };
  }

  // Products with every word come first; when there are none, those with the most words found.
  const result = await db.query<{ id: string; total: number; partial: boolean }>(
    `with found as (
       select p.id, p.stock, p.updated_at, f.exact, f.all_words, f.word_match, f.matched, f.score,
              bool_or(f.exact or f.all_words) over () as complete
       from catalog_search_products($1, ${add(query)}) f
       join products p on p.id = f.product_id
       where ${where.join(" and ")}
     )
     select id, count(*) over () as total, not complete as partial
     from found p
     where exact or all_words or not complete
     order by exact desc, all_words desc, matched desc, word_match desc, ${stockOrder}score desc, updated_at desc, id
     limit ${limit} offset ${offset}`,
    params,
  );
  return {
    ids: result.rows.map((row) => row.id),
    total: Number(result.rows[0]?.total ?? 0),
    partial: result.rows[0]?.partial ?? false,
  };
}
