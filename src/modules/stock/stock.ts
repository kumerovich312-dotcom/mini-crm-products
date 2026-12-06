import { getPool } from "@/lib/db/pool";
import { searchProductIds } from "@/modules/catalog/product-search";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import { variantAxisOrder } from "@/modules/stock/documents";
import type { StockAvailability, StockGridProduct, StockTotals } from "@/modules/stock/types";
import type { VariantOptions } from "@/types/database";

// «Остатки»: products with a column per point. Server-only reads.

export const STOCK_PAGE_SIZE = 30;

const STOCK_FILTER: Record<StockAvailability, "available" | "low" | "none" | null> = {
  all: null,
  in: "available",
  low: "low",
  out: "none",
};

/** A page of products (by name) with their variants and what each point has. */
export async function listStockGrid(
  companyId: string,
  filters: { query?: string | null; categoryId?: string | null; availability?: StockAvailability },
  page: number,
  withCost: boolean,
): Promise<{ products: StockGridProduct[]; total: number }> {
  const found = await searchProductIds(
    companyId,
    {
      query: filters.query || null,
      categoryId: filters.categoryId || null,
      // A service has no stock: it is not a row of «Остатки».
      kind: "goods",
      stock: STOCK_FILTER[filters.availability ?? "all"],
    },
    { limit: STOCK_PAGE_SIZE, offset: Math.max(0, page - 1) * STOCK_PAGE_SIZE, order: "name" },
  );
  if (found.ids.length === 0) return { products: [], total: found.total };

  const pool = getPool();
  const [products, variants, balances, minimums, axes] = await Promise.all([
    pool.query<{ id: string; name: string; sku: string; photo: string | null }>(
      `select p.id, p.name, p.sku,
              (select coalesce(m.thumbnail_url, m.processed_url, m.original_url)
               from product_media m
               where m.company_id = p.company_id and m.product_id = p.id and m.media_type = 'photo'
               order by m.sort_order, m.created_at limit 1) as photo
       from products p
       where p.company_id = $1 and p.id = any($2::uuid[])`,
      [companyId, found.ids],
    ),
    pool.query<{ id: string; product_id: string; options: VariantOptions; sku: string; is_active: boolean }>(
      `select id, product_id, options, sku, is_active
       from product_variants
       where company_id = $1 and product_id = any($2::uuid[])
       order by sort_order, sku`,
      [companyId, found.ids],
    ),
    pool.query<{ variant_id: string; warehouse_id: string; quantity: string; reserved: string; avg_cost: string | null }>(
      `select b.variant_id, b.warehouse_id, b.quantity, b.reserved, b.avg_cost
       from stock_balances b
       join product_variants v on v.id = b.variant_id and v.company_id = b.company_id
       where b.company_id = $1 and v.product_id = any($2::uuid[])`,
      [companyId, found.ids],
    ),
    listMinimums(companyId, found.ids),
    variantAxisOrder(companyId),
  ]);

  type Acc = { byWarehouse: Record<string, number>; total: number; reserved: number; value: number; known: number };
  const byVariant = new Map<string, Acc>();
  for (const row of balances.rows) {
    const acc = byVariant.get(row.variant_id) ?? { byWarehouse: {}, total: 0, reserved: 0, value: 0, known: 0 };
    const quantity = Number(row.quantity);
    acc.byWarehouse[row.warehouse_id] = quantity;
    acc.total += quantity;
    acc.reserved += Number(row.reserved);
    if (row.avg_cost !== null && quantity > 0) {
      acc.value += quantity * Number(row.avg_cost);
      acc.known += quantity;
    }
    byVariant.set(row.variant_id, acc);
  }

  const variantsByProduct = new Map<string, StockGridProduct["variants"]>();
  const optionsByProduct = new Map<string, boolean>();
  for (const row of variants.rows) {
    const acc = byVariant.get(row.id);
    const list = variantsByProduct.get(row.product_id) ?? [];
    list.push({
      variantId: row.id,
      title: variantLabel(row.options ?? {}, axes),
      sku: row.sku,
      isActive: row.is_active,
      byWarehouse: acc?.byWarehouse ?? {},
      total: Math.round((acc?.total ?? 0) * 1000) / 1000,
      reserved: acc?.reserved ?? 0,
      avgCost: withCost && acc && acc.known > 0 ? Math.round((acc.value / acc.known) * 100) / 100 : null,
      min: minimums.get(row.id) ?? null,
    });
    variantsByProduct.set(row.product_id, list);
    if (Object.keys(row.options ?? {}).length > 0) optionsByProduct.set(row.product_id, true);
  }

  const byId = new Map(products.rows.map((row) => [row.id, row]));
  return {
    total: found.total,
    products: found.ids.flatMap((id) => {
      const product = byId.get(id);
      if (!product) return [];
      return [
        {
          productId: id,
          name: product.name,
          sku: product.sku,
          photo: product.photo,
          hasOptions: optionsByProduct.get(id) ?? false,
          hasMinimums: (variantsByProduct.get(id) ?? []).some((variant) => variant.min !== null),
          variants: variantsByProduct.get(id) ?? [],
        },
      ];
    }),
  };
}

/** Minimums («Мин.») of the variants of these products, by variant id. */
export async function listMinimums(companyId: string, productIds: string[]): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const result = await getPool().query<{ variant_id: string; quantity: number }>(
    `select m.variant_id, m.quantity
     from stock_minimums m
     join product_variants v on v.id = m.variant_id and v.company_id = m.company_id
     where m.company_id = $1 and v.product_id = any($2::uuid[])`,
    [companyId, productIds],
  );
  return new Map(result.rows.map((row) => [row.variant_id, Number(row.quantity)]));
}

/** Tiles above the grid: the whole company, not the filtered page. */
export async function stockTotals(companyId: string, withCost: boolean): Promise<StockTotals> {
  const result = await getPool().query<{
    in_stock: number;
    value: string | null;
    unknown_cost: string | null;
    reserved: string | null;
    low: number;
    out: number;
  }>(
    `select
       (select count(*)::int from product_variants v where v.company_id = $1 and v.stock > 0) as in_stock,
       (select sum(b.quantity * b.avg_cost) from stock_balances b where b.company_id = $1) as value,
       (select sum(b.quantity) from stock_balances b where b.company_id = $1 and b.avg_cost is null) as unknown_cost,
       (select sum(b.reserved) from stock_balances b where b.company_id = $1) as reserved,
       (select count(*)::int from products p where p.company_id = $1 and stock_product_is_low(p.company_id, p.id, p.stock)) as low,
       (select count(*)::int from product_variants v
        join products p on p.id = v.product_id and p.company_id = v.company_id
        -- A service is at 0 for ever: that is not «нет в наличии».
        where v.company_id = $1 and v.stock <= 0 and v.is_active and p.status <> 'draft' and p.kind = 'goods') as out`,
    [companyId],
  );
  const row = result.rows[0];
  return {
    inStock: row.in_stock,
    value: withCost ? Math.round(Number(row.value ?? 0)) : null,
    unknownCost: withCost ? Number(row.unknown_cost ?? 0) : 0,
    reserved: Number(row.reserved ?? 0),
    low: row.low,
    out: row.out,
  };
}
