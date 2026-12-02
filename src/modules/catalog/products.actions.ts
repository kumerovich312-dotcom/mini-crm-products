"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";
import {
  searchProductIds,
  type ProductFieldFilter,
  type ProductSearchFilters,
  type ProductStockFilter,
} from "@/modules/catalog/product-search";
import { MAX_SEARCH_QUERY_LENGTH, PRODUCTS_PAGE_SIZE } from "@/modules/catalog/search-limits";
import { NO_CATEGORY } from "@/modules/catalog/category-tree";
import { listCategories, listCustomFields } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { can } from "@/server/permissions";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import type {
  Category,
  CustomField,
  Product,
  ProductCustomValue,
  ProductMedia,
  ProductStatus,
  VariantOptions,
} from "@/types/database";

/** Variants of a product: how many sizes, colours… and which ones. */
export type ProductVariantSummary = {
  productId: string;
  /** 0 for a product without variants. */
  count: number;
  /** "38, 39, 40" or "38 / чёрный, 39 / чёрный". */
  labels: string[];
};

/** What the products list needs once: categories and characteristics for the filters. */
export type ProductsCatalogData = {
  categories: Category[];
  customFields: CustomField[];
  /** All products of the company, whatever the filters. */
  productCount: number;
  /** Products directly in each category (without its subcategories), by category id. */
  categoryCounts: Record<string, number>;
  /** Products without a category. */
  uncategorizedCount: number;
  /** May change the category tree (the gear next to it). */
  canManageCategories: boolean;
};

/** Filters of the products list, as the page sends them. */
export type ProductsListFilters = {
  query?: string;
  /** A category id (with its subcategories), or NO_CATEGORY for products without one. */
  categoryId?: string;
  status?: string;
  /** in_stock: more than 3; low_stock: 1–3; out_of_stock: none. */
  stock?: string;
  priceMin?: number | null;
  priceMax?: number | null;
  /** Characteristic values (sizes, colours…): one of the values per characteristic. */
  fields?: ProductFieldFilter[];
};

export type ProductsListPage = {
  products: Product[];
  total: number;
  /** No product has every word of the search: these have some of them. */
  partial: boolean;
  media: ProductMedia[];
  variants: ProductVariantSummary[];
};

export type ProductsExportData = {
  products: Product[];
  /** Main photo and the number of photos and videos, per product that has any. */
  media: Array<{ product_id: string; main_url: string | null; count: number }>;
  customValues: ProductCustomValue[];
  /** Barcodes of products without variants (variants keep their own in the card). */
  barcodes: Array<{ product_id: string; barcode: string }>;
};

/** Products in one export file; the page loads them in batches of EXPORT_BATCH. */
const MAX_EXPORT_PRODUCTS = 50_000;
const EXPORT_BATCH = 2000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: ProductStatus[] = ["active", "hidden", "out_of_stock", "draft"];
const STOCK_FILTERS: Record<string, ProductStockFilter> = { in_stock: "plenty", low_stock: "low", out_of_stock: "none" };

function cleanProductId(value: unknown) {
  const id = String(value ?? "").trim();
  if (!UUID_PATTERN.test(id)) throw new ActionError("Товар не найден.", 404);
  return id;
}

function cleanPrice(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0) throw new ActionError("Цена в фильтре должна быть числом не меньше нуля.");
  return price;
}

/** The page's filters, checked: they come from the browser. */
function cleanFilters(input: ProductsListFilters | undefined): ProductSearchFilters {
  const filters = input ?? {};
  const rawCategoryId = String(filters.categoryId ?? "").trim();
  const withoutCategory = rawCategoryId === NO_CATEGORY;
  const categoryId = withoutCategory ? "" : rawCategoryId;
  if (categoryId && !UUID_PATTERN.test(categoryId)) throw new ActionError("Категория не найдена.");
  const status = String(filters.status ?? "");
  const stock = String(filters.stock ?? "");
  const fields = Array.isArray(filters.fields) ? filters.fields.slice(0, 10) : [];

  return {
    query: String(filters.query ?? "").slice(0, MAX_SEARCH_QUERY_LENGTH),
    categoryId: categoryId || null,
    withoutCategory,
    statuses: STATUSES.includes(status as ProductStatus) ? [status as ProductStatus] : null,
    stock: STOCK_FILTERS[stock] ?? null,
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

async function productExists(id: string, companyId: string) {
  const result = await getPool().query("select 1 from products where id = $1 and company_id = $2", [id, companyId]);
  return result.rowCount === 1;
}

/** Products by id, in the order of the ids. */
async function productsInOrder(companyId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const result = await getPool().query<Product>(
    "select * from products where company_id = $1 and id = any($2::uuid[])",
    [companyId, ids],
  );
  const byId = new Map(result.rows.map((product) => [product.id, product]));
  return ids.map((id) => byId.get(id)).filter((product): product is Product => Boolean(product));
}

async function productMedia(companyId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const result = await getPool().query<ProductMedia>(
    `select * from product_media
     where company_id = $1 and product_id = any($2::uuid[])
     order by sort_order asc, created_at asc`,
    [companyId, ids],
  );
  return result.rows;
}

async function variantSummaries(companyId: string, ids: string[]): Promise<ProductVariantSummary[]> {
  if (ids.length === 0) return [];
  const [variants, fields] = await Promise.all([
    getPool().query<{ product_id: string; options: VariantOptions }>(
      `select product_id, options
       from product_variants
       where company_id = $1 and product_id = any($2::uuid[]) and options <> '{}'::jsonb
       order by product_id, sort_order, sku`,
      [companyId, ids],
    ),
    listCustomFields(companyId),
  ]);
  const axisOrder = fields.map((field) => field.id);
  const summaries = new Map<string, ProductVariantSummary>();
  for (const row of variants.rows) {
    const summary = summaries.get(row.product_id) ?? { productId: row.product_id, count: 0, labels: [] };
    summary.count += 1;
    summary.labels.push(variantLabel(row.options, axisOrder));
    summaries.set(row.product_id, summary);
  }
  return [...summaries.values()];
}

/** Categories with their product counts and characteristics for the filters of the products list. */
export async function loadProductsCatalog(): Promise<ActionResult<ProductsCatalogData>> {
  return runAction("Products catalog error", async () => {
    const { companyId, role } = await requireCompany();
    const [categories, customFields, counts] = await Promise.all([
      listCategories(companyId),
      listCustomFields(companyId),
      getPool().query<{ category_id: string | null; count: number }>(
        "select category_id, count(*)::int as count from products where company_id = $1 group by category_id",
        [companyId],
      ),
    ]);
    const categoryCounts: Record<string, number> = {};
    let productCount = 0;
    let uncategorizedCount = 0;
    for (const row of counts.rows) {
      productCount += row.count;
      if (row.category_id) categoryCounts[row.category_id] = row.count;
      else uncategorizedCount = row.count;
    }
    return {
      categories,
      customFields,
      productCount,
      categoryCounts,
      uncategorizedCount,
      canManageCategories: can(role, "catalog.structure"),
    };
  });
}

/** One page of the products list: search, filters, the newest changes first (or the best matches). */
export async function searchProductsList(
  input: ProductsListFilters,
  page: number,
): Promise<ActionResult<ProductsListPage>> {
  return runAction("Products list error", async () => {
    const { companyId } = await requireCompany();
    const filters = cleanFilters(input);
    const pageNumber = Number.isInteger(page) && page > 0 ? Math.min(page, 100_000) : 1;

    const found = await searchProductIds(companyId, filters, {
      limit: PRODUCTS_PAGE_SIZE,
      offset: (pageNumber - 1) * PRODUCTS_PAGE_SIZE,
    });
    const [products, media, variants] = await Promise.all([
      productsInOrder(companyId, found.ids),
      productMedia(companyId, found.ids),
      variantSummaries(companyId, found.ids),
    ]);
    return { products, total: found.total, partial: found.partial, media, variants };
  });
}

/** Ids of the listed products for printing their labels; total tells when there are too many. */
export async function listProductIdsForLabels(
  input: ProductsListFilters,
): Promise<ActionResult<{ ids: string[]; total: number }>> {
  return runAction("Products labels list error", async () => {
    const { companyId } = await requireCompany();
    const found = await searchProductIds(companyId, cleanFilters(input), { limit: MAX_LABEL_PRODUCTS });
    return { ids: found.ids, total: found.total };
  });
}

/** Export, step 1: ids of the listed products in list order. */
export async function listProductIdsForExport(
  input: ProductsListFilters,
): Promise<ActionResult<{ ids: string[]; batchSize: number }>> {
  return runAction("Products export list error", async () => {
    const { companyId } = await requireCompany();
    const found = await searchProductIds(companyId, cleanFilters(input), { limit: MAX_EXPORT_PRODUCTS });
    if (found.total > MAX_EXPORT_PRODUCTS) {
      throw new ActionError(
        `В списке ${found.total.toLocaleString("ru-RU")} товаров, за раз выгружается не больше ` +
          `${MAX_EXPORT_PRODUCTS.toLocaleString("ru-RU")}. Сузьте список фильтрами.`,
      );
    }
    return { ids: found.ids, batchSize: EXPORT_BATCH };
  });
}

/** Export, step 2: products of one batch of ids with photos, characteristics and barcodes, in that order. */
export async function loadProductsExport(productIds: string[]): Promise<ActionResult<ProductsExportData>> {
  return runAction("Products export error", async () => {
    const { companyId } = await requireCompany();
    if (!Array.isArray(productIds) || productIds.length > EXPORT_BATCH) throw new ActionError("Слишком много товаров за раз.");
    const ids = productIds.map(cleanProductId);
    if (ids.length === 0) return { products: [], media: [], customValues: [], barcodes: [] };
    const pool = getPool();
    const [products, media, customValues, barcodes] = await Promise.all([
      productsInOrder(companyId, ids),
      pool.query<{ product_id: string; main_url: string | null; count: number }>(
        `select product_id, count(*)::int as count,
                (array_agg(coalesce(processed_url, original_url) order by sort_order, created_at)
                   filter (where media_type = 'photo'))[1] as main_url
         from product_media
         where company_id = $1 and product_id = any($2::uuid[])
         group by product_id`,
        [companyId, ids],
      ),
      pool.query<ProductCustomValue>(
        "select * from product_custom_values where company_id = $1 and product_id = any($2::uuid[])",
        [companyId, ids],
      ),
      pool.query<{ product_id: string; barcode: string }>(
        `select v.product_id, v.barcode
         from product_variants v
         where v.company_id = $1 and v.product_id = any($2::uuid[]) and v.options = '{}'::jsonb`,
        [companyId, ids],
      ),
    ]);
    return { products, media: media.rows, customValues: customValues.rows, barcodes: barcodes.rows };
  });
}

/**
 * Hides an active product (also removing it from the bot/API) or shows a hidden one again.
 * Drafts and out-of-stock products are never switched to active this way.
 */
export async function setProductHidden(productId: string, hidden: boolean): Promise<ActionResult<Product>> {
  return runAction("Product visibility error", async () => {
    const context = await requirePermission("catalog.edit");
    const id = cleanProductId(productId);

    return withTransaction(async (client) => {
      const result = await client.query<Product>(
        hidden
          ? `update products set status = 'hidden', is_visible_in_api = false
             where id = $1 and company_id = $2 and status in ('active', 'hidden') returning *`
          : `update products set status = 'active'
             where id = $1 and company_id = $2 and status in ('active', 'hidden') returning *`,
        [id, context.companyId],
      );

      const product = result.rows[0];
      if (!product) {
        if (!(await productExists(id, context.companyId))) throw new ActionError("Товар не найден.", 404);
        throw new ActionError("Черновик или товар без наличия нельзя случайно перевести в активный статус через скрытие.");
      }
      await recordAudit(
        context,
        {
          action: hidden ? "product.hide" : "product.show",
          entityType: "product",
          entityId: product.id,
          summary: `${hidden ? "Скрыт" : "Снова показан"} товар «${product.name}» (${product.sku})`,
        },
        client,
      );
      return product;
    });
  });
}

/** Turns showing the product to the bot/API on or off. Hidden products and drafts must be activated first. */
export async function setProductApiVisibility(productId: string, visible: boolean): Promise<ActionResult<Product>> {
  return runAction("Product API visibility error", async () => {
    const context = await requirePermission("catalog.edit");
    const id = cleanProductId(productId);

    return withTransaction(async (client) => {
      const result = await client.query<Product>(
        `update products set is_visible_in_api = $3
         where id = $1 and company_id = $2 and status not in ('hidden', 'draft') returning *`,
        [id, context.companyId, Boolean(visible)],
      );

      const product = result.rows[0];
      if (!product) {
        if (!(await productExists(id, context.companyId))) throw new ActionError("Товар не найден.", 404);
        throw new ActionError("Сначала активируйте товар");
      }
      await recordAudit(
        context,
        {
          action: "product.update",
          entityType: "product",
          entityId: product.id,
          summary: `Товар «${product.name}» (${product.sku}) ${visible ? "показывается боту и в API" : "скрыт от бота и API"}`,
          details: { changes: { is_visible_in_api: { from: !visible, to: Boolean(visible) } } },
        },
        client,
      );
      return product;
    });
  });
}

/** Deletes a product; its media rows and custom field values are removed by the foreign key cascade. */
export async function deleteProduct(productId: string): Promise<ActionResult<null>> {
  return runAction("Product delete error", async () => {
    const context = await requirePermission("catalog.delete");
    const id = cleanProductId(productId);

    await withTransaction(async (client) => {
      const result = await client.query<{ name: string; sku: string; price: number; stock: number }>(
        "delete from products where id = $1 and company_id = $2 returning name, sku, price, stock",
        [id, context.companyId],
      );
      if (result.rowCount !== 1) throw new ActionError("Товар не найден.", 404);
      const { name, sku, price, stock } = result.rows[0];
      await recordAudit(
        context,
        {
          action: "product.delete",
          entityType: "product",
          entityId: id,
          summary: `Удалён товар «${name}» (${sku})`,
          details: { price, stock },
        },
        client,
      );
    });
    return null;
  });
}
