"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";
import { cleanProductFilters, type ProductsListFilters } from "@/modules/catalog/product-filters";
import { searchProductIds } from "@/modules/catalog/product-search";
import { PRODUCTS_PAGE_SIZE } from "@/modules/catalog/search-limits";
import { listCategories, listCustomFields } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { has } from "@/server/permissions";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import { productsWithStockHistory } from "@/modules/stock/catalog-stock";
import type {
  Category,
  CustomField,
  Product,
  ProductCustomValue,
  ProductMedia,
  VariantOptions,
} from "@/types/database";

export type { ProductsListFilters };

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
  /** All products of the company, whatever the filters (goods and services). */
  productCount: number;
  /** How many of them are services. */
  serviceCount: number;
  /** Products directly in each category (without its subcategories), by category id. */
  categoryCounts: Record<string, number>;
  /** Products without a category. */
  uncategorizedCount: number;
  /** May change the category tree (the gear next to it). */
  canManageCategories: boolean;
  /** What the signed-in role may do in the list: bulk actions, menus. The server checks again. */
  permissions: ProductsListPermissions;
};

export type ProductsListPermissions = {
  edit: boolean;
  delete: boolean;
  bulkPrice: boolean;
  /** Categories, characteristics, synonyms. */
  structure: boolean;
  import: boolean;
  labelTemplates: boolean;
  audit: boolean;
  /** «Описания с ИИ» for the chosen products. */
  aiBulk: boolean;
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

function cleanProductId(value: unknown) {
  const id = String(value ?? "").trim();
  if (!UUID_PATTERN.test(id)) throw new ActionError("Товар не найден.", 404);
  return id;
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
    const context = await requireCompany();
    const { companyId } = context;
    const [categories, customFields, counts] = await Promise.all([
      listCategories(companyId),
      listCustomFields(companyId),
      getPool().query<{ category_id: string | null; count: number; services: number }>(
        `select category_id, count(*)::int as count, (count(*) filter (where kind = 'service'))::int as services
         from products where company_id = $1 group by category_id`,
        [companyId],
      ),
    ]);
    const categoryCounts: Record<string, number> = {};
    let productCount = 0;
    let serviceCount = 0;
    let uncategorizedCount = 0;
    for (const row of counts.rows) {
      productCount += row.count;
      serviceCount += row.services;
      if (row.category_id) categoryCounts[row.category_id] = row.count;
      else uncategorizedCount = row.count;
    }
    return {
      categories,
      customFields,
      productCount,
      serviceCount,
      categoryCounts,
      uncategorizedCount,
      canManageCategories: has(context, "catalog.structure"),
      permissions: {
        edit: has(context, "catalog.edit"),
        delete: has(context, "catalog.delete"),
        bulkPrice: has(context, "catalog.bulk_price"),
        structure: has(context, "catalog.structure"),
        import: has(context, "catalog.import"),
        labelTemplates: has(context, "labels.manage"),
        audit: has(context, "audit.view"),
        aiBulk: has(context, "catalog.ai_bulk"),
      },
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
    const filters = cleanProductFilters(input);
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
    // Labels are for goods: services of the list are left out, and do not count towards the limit.
    const filters = cleanProductFilters(input);
    if (filters.kind === "service") return { ids: [], total: 0 };
    const found = await searchProductIds(companyId, { ...filters, kind: "goods" }, { limit: MAX_LABEL_PRODUCTS });
    return { ids: found.ids, total: found.total };
  });
}

/** Export, step 1: ids of the listed products in list order. */
export async function listProductIdsForExport(
  input: ProductsListFilters,
): Promise<ActionResult<{ ids: string[]; batchSize: number }>> {
  return runAction("Products export list error", async () => {
    const { companyId } = await requireCompany();
    const found = await searchProductIds(companyId, cleanProductFilters(input), { limit: MAX_EXPORT_PRODUCTS });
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

/**
 * A new price of one product, e.g. from the staff Telegram bot. Like «Новая цена» of the bulk action:
 * the variants drop their own prices and follow the product's.
 */
export async function setProductPrice(productId: string, rawPrice: number): Promise<ActionResult<{ name: string; sku: string; from: number; to: number }>> {
  return runAction("Product price error", async () => {
    const context = await requirePermission("catalog.edit");
    const id = cleanProductId(productId);
    const price = Math.round(Number(rawPrice) * 100) / 100;
    if (!Number.isFinite(price) || price < 0 || price >= 1e12) throw new ActionError("Цена — число не меньше нуля, например 3500.");

    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; sku: string; price: number }>(
        "select name, sku, price from products where id = $1 and company_id = $2 for update",
        [id, context.companyId],
      );
      const product = found.rows[0];
      if (!product) throw new ActionError("Товар не найден.", 404);
      const own = await client.query(
        "update product_variants set price = null where company_id = $1 and product_id = $2 and price is not null",
        [context.companyId, id],
      );
      const from = Number(product.price);
      if (from === price && !own.rowCount) return { name: product.name, sku: product.sku, from, to: price };
      await client.query("update products set price = $3 where id = $1 and company_id = $2", [id, context.companyId, price]);
      await recordAudit(
        context,
        {
          action: "product.update",
          entityType: "product",
          entityId: id,
          summary:
            `Цена товара «${product.name}» (${product.sku}): ${from} → ${price}` +
            (own.rowCount ? `, свои цены вариантов сброшены: ${own.rowCount}` : ""),
          details: { changes: { price: { from, to: price } }, variants_changed: own.rowCount ?? 0 },
        },
        client,
      );
      return { name: product.name, sku: product.sku, from, to: price };
    });
  });
}

/** Deletes a product; its media rows and custom field values are removed by the foreign key cascade. */
export async function deleteProduct(productId: string): Promise<ActionResult<null>> {
  return runAction("Product delete error", async () => {
    const context = await requirePermission("catalog.delete");
    const id = cleanProductId(productId);

    await withTransaction(async (client) => {
      if ((await productsWithStockHistory(client, context.companyId, [id])).length > 0) {
        throw new ActionError(
          "Товар уже был на складе (есть документы) — удалить его нельзя: история остатков должна сохраниться. Скройте товар — статус «Скрыт».",
        );
      }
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
