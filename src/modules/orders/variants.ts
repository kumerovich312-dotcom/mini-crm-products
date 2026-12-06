// Goods as an order line keeps them: the product name, the variant («42 / белый») and the article at the time
// of the sale. No "use server".

import type { Pool, PoolClient } from "pg";

import { variantLabel } from "@/modules/catalog/variant-helpers";
import { variantAxisOrder } from "@/modules/stock/documents";
import type { VariantOptions } from "@/types/database";

export type VariantSnapshot = {
  id: string;
  productId: string;
  name: string;
  label: string | null;
  sku: string;
  price: number;
  /** A service: nothing is held for it and nothing leaves a point. */
  isService: boolean;
  /** The line counts in the seller's percent. */
  inPercent: boolean;
};

export async function variantSnapshots(runner: Pool | PoolClient, companyId: string, ids: string[]): Promise<Map<string, VariantSnapshot>> {
  if (ids.length === 0) return new Map();
  const [rows, axes] = await Promise.all([
    runner.query<{
      id: string;
      product_id: string;
      name: string;
      options: VariantOptions | null;
      sku: string;
      price: string;
      is_service: boolean;
      in_percent: boolean;
    }>(
      `select v.id, v.product_id, p.name, v.options, v.sku, coalesce(v.price, p.price) as price,
              p.kind = 'service' as is_service, p.in_sales_percent as in_percent
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and v.id = any($2::uuid[])`,
      [companyId, [...new Set(ids)]],
    ),
    variantAxisOrder(companyId, runner),
  ]);
  return new Map(
    rows.rows.map((row) => [
      row.id,
      {
        id: row.id,
        productId: row.product_id,
        name: row.name.slice(0, 300),
        label: variantLabel(row.options ?? {}, axes).slice(0, 200) || null,
        sku: row.sku.slice(0, 100),
        price: Number(row.price),
        isService: row.is_service,
        inPercent: row.in_percent,
      },
    ]),
  );
}

/** «Кроссовки Nike 42 / белый × 2, Носки × 1». */
export function itemsText(items: Array<{ name: string; label: string | null; quantity: number }>, max = 3): string {
  const shown = items.slice(0, max).map((item) => `${item.name}${item.label ? ` ${item.label}` : ""} × ${item.quantity}`);
  return items.length > max ? `${shown.join(", ")} и ещё ${items.length - max}` : shown.join(", ");
}
