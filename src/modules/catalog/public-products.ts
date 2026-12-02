import { getPool } from "@/lib/db/pool";
import { searchProductIds, type ProductFieldFilter } from "@/modules/catalog/product-search";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import type { CustomFieldType, MediaType, VariantOptions } from "@/types/database";

// Read-only product catalog for the external AI bot (/api/public/products).
// Only active products that are visible in the API and in stock are exposed.

export type PublicProduct = {
  id: string;
  sku: string;
  name: string;
  category: { id: string; name: string; code: string } | null;
  price: number;
  stock: number;
  status: string;
  description: string | null;
  keywords: string[];
  custom_fields: Record<string, string | number | boolean | null>;
  media: Array<{ type: MediaType; url: string; thumbnail_url: string | null }>;
  /** EAN-13 / EAN-8 / UPC-A of a product without variants; null when the variants have their own. */
  barcode: string | null;
  /** Sizes, colours…: on sale variants only; empty for a product without variants. */
  variants: PublicVariant[];
};

export type PublicVariant = {
  sku: string;
  barcode: string;
  /** "38 / чёрный". */
  title: string;
  /** Characteristic key → value, e.g. { "size": "38" }. */
  options: Record<string, string>;
  price: number;
  stock: number;
};

export type PublicProductFilters = {
  /** Words, SKU or barcode: word forms, typos and the shop's synonyms are found too. */
  query?: string;
  sku?: string;
  /** Exact barcode of the product or of one of its variants on sale. */
  barcode?: string;
  /** Category name or code, with its subcategories. */
  category?: string;
  /** Category id, with its subcategories. */
  categoryId?: string;
  priceMin?: number | null;
  priceMax?: number | null;
  /** Characteristic key → wanted values: { size: ["42"] }. Sizes and colours count only in stock. */
  fields?: Record<string, string[]>;
  limit: number;
};

export type PublicProductSearch = {
  products: PublicProduct[];
  /** No product has every word of the query: these have some of them. */
  partial: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string) {
  return UUID_RE.test(value);
}

type ProductRow = {
  id: string;
  sku: string;
  name: string;
  price: number;
  stock: number;
  status: string;
  description: string | null;
  keywords: string[];
  category_id: string | null;
  category_name: string | null;
  category_code: string | null;
};

const PRODUCT_COLUMNS = `
  p.id, p.sku, p.name, p.price, p.stock, p.status, p.description, p.keywords,
  c.id as category_id, c.name as category_name, c.code as category_code`;

const VISIBLE = `p.company_id = $1 and p.status = 'active' and p.is_visible_in_api and p.stock > 0`;

/** Media URLs are stored relative (/media/...); the external bot needs absolute ones. */
function absoluteUrl(url: string | null) {
  if (!url || !url.startsWith("/")) return url;
  const base = (process.env.PUBLIC_APP_URL || "").replace(/\/$/, "");
  return `${base}${url}`;
}

async function attachDetails(companyId: string, rows: ProductRow[]): Promise<PublicProduct[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const [media, values, variants, fields] = await Promise.all([
    getPool().query<{ product_id: string; media_type: MediaType; url: string; thumbnail_url: string | null }>(
      `select product_id, media_type, coalesce(processed_url, original_url) as url, thumbnail_url
       from product_media
       where company_id = $1 and product_id = any($2::uuid[])
       order by sort_order asc, created_at asc`,
      [companyId, ids],
    ),
    getPool().query<{
      product_id: string;
      key: string;
      field_type: CustomFieldType;
      value_text: string | null;
      value_number: number | null;
      value_boolean: boolean | null;
    }>(
      // Only the characteristics of the product's category (values of others are kept but hidden).
      `select v.product_id, f.key, f.field_type, v.value_text, v.value_number, v.value_boolean
       from product_custom_values v
       join custom_fields f on f.id = v.custom_field_id and f.company_id = v.company_id
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and v.product_id = any($2::uuid[]) and f.is_visible_in_api
         and v.custom_field_id in (select catalog_category_field_ids(p.company_id, p.category_id))`,
      [companyId, ids],
    ),
    getPool().query<{
      product_id: string;
      sku: string;
      options: VariantOptions;
      price: number | null;
      stock: number;
      barcode: string;
    }>(
      // The variant without options of a simple product is read too: it holds the product's barcode.
      `select product_id, sku, options, price, stock, barcode
       from product_variants
       where company_id = $1 and product_id = any($2::uuid[]) and (is_active or options = '{}'::jsonb)
       order by sort_order, sku`,
      [companyId, ids],
    ),
    getPool().query<{ id: string; key: string }>(
      "select id, key from custom_fields where company_id = $1 order by sort_order, name",
      [companyId],
    ),
  ]);
  const fieldKeys = new Map(fields.rows.map((field) => [field.id, field.key]));
  const axisOrder = fields.rows.map((field) => field.id);

  return rows.map((row) => {
    const own = variants.rows.filter((variant) => variant.product_id === row.id);
    const simple = own.find((variant) => Object.keys(variant.options).length === 0);
    const customFields: PublicProduct["custom_fields"] = {};
    for (const value of values.rows) {
      if (value.product_id !== row.id) continue;
      customFields[value.key] =
        value.field_type === "number"
          ? value.value_number
          : value.field_type === "boolean"
            ? value.value_boolean
            : value.value_text;
    }

    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      category: row.category_id ? { id: row.category_id, name: row.category_name ?? "", code: row.category_code ?? "" } : null,
      price: row.price,
      stock: row.stock,
      status: row.status,
      description: row.description,
      keywords: row.keywords,
      custom_fields: customFields,
      media: media.rows
        .filter((item) => item.product_id === row.id)
        .map((item) => ({
          type: item.media_type,
          url: absoluteUrl(item.url) ?? item.url,
          thumbnail_url: absoluteUrl(item.thumbnail_url),
        })),
      barcode: simple?.barcode ?? null,
      variants: own
        .filter((variant) => Object.keys(variant.options).length > 0)
        .map((variant) => ({
          sku: variant.sku,
          barcode: variant.barcode,
          title: variantLabel(variant.options, axisOrder),
          options: Object.fromEntries(
            Object.entries(variant.options).map(([fieldId, value]) => [fieldKeys.get(fieldId) ?? fieldId, value]),
          ),
          price: variant.price ?? row.price,
          stock: variant.stock,
        })),
    };
  });
}

/** Products the bot may offer: active, shown to the API, in stock; the best matches first. */
export async function findPublicProducts(companyId: string, filters: PublicProductFilters): Promise<PublicProductSearch> {
  if (filters.categoryId && !isUuid(filters.categoryId)) return { products: [], partial: false };

  // Characteristics are named by their key in the API; only those shown to the API can filter.
  const fieldFilters: ProductFieldFilter[] = [];
  const wanted = Object.entries(filters.fields ?? {}).filter(([, values]) => values.length > 0);
  if (wanted.length > 0) {
    const fields = await getPool().query<{ id: string; key: string }>(
      "select id, key from custom_fields where company_id = $1 and is_visible_in_api and key = any($2::text[])",
      [companyId, wanted.map(([key]) => key)],
    );
    const idByKey = new Map(fields.rows.map((field) => [field.key, field.id]));
    for (const [key, values] of wanted) {
      const fieldId = idByKey.get(key);
      // An unknown characteristic can't be met.
      if (!fieldId) return { products: [], partial: false };
      fieldFilters.push({ fieldId, values });
    }
  }

  const found = await searchProductIds(
    companyId,
    {
      query: filters.query,
      sku: filters.sku,
      barcode: filters.barcode,
      categoryId: filters.categoryId || null,
      categoryText: filters.category,
      publicOnly: true,
      priceMin: filters.priceMin,
      priceMax: filters.priceMax,
      fields: fieldFilters,
      variantsInStock: true,
    },
    { limit: filters.limit, inStockFirst: true },
  );
  if (found.ids.length === 0) return { products: [], partial: false };

  const result = await getPool().query<ProductRow>(
    `select ${PRODUCT_COLUMNS}
     from products p
     left join categories c on c.id = p.category_id and c.company_id = p.company_id
     where p.company_id = $1 and p.id = any($2::uuid[])`,
    [companyId, found.ids],
  );
  const byId = new Map(result.rows.map((row) => [row.id, row]));
  const rows = found.ids.map((id) => byId.get(id)).filter((row): row is ProductRow => Boolean(row));
  return { products: await attachDetails(companyId, rows), partial: found.partial };
}

export async function getPublicProduct(companyId: string, id: string): Promise<PublicProduct | null> {
  if (!isUuid(id)) return null;
  const result = await getPool().query<ProductRow>(
    `select ${PRODUCT_COLUMNS}
     from products p
     left join categories c on c.id = p.category_id and c.company_id = p.company_id
     where ${VISIBLE} and p.id = $2`,
    [companyId, id],
  );
  const [product] = await attachDetails(companyId, result.rows);
  return product ?? null;
}
