"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, type ActionResult } from "@/server/action";
import { requireCompany } from "@/server/context";
import type { Product } from "@/types/database";

export type DashboardStats = {
  totalProducts: number;
  inStock: number;
  lowStock: number;
  outOfStock: number;
  lastUpdatedAt: string | null;
};

export type DashboardProduct = Pick<Product, "id" | "sku" | "name" | "price" | "stock" | "status" | "kind" | "updated_at"> & {
  category_name: string | null;
};

export type DashboardImport = {
  id: string;
  file_name: string;
  status: string;
  success_rows: number;
  error_rows: number;
  created_at: string;
};

export type DashboardSummary = {
  stats: DashboardStats;
  recentProducts: DashboardProduct[];
  recentImports: DashboardImport[];
};

/** KPI counts over all products of the company, plus the 5 latest products and imports. */
export async function getDashboardSummary(): Promise<ActionResult<DashboardSummary>> {
  return runAction("Dashboard data error", async () => {
    const { companyId } = await requireCompany();
    const pool = getPool();

    const [statsResult, productsResult, importsResult] = await Promise.all([
      pool.query<DashboardStats>(
        `select
           count(*)::int as "totalProducts",
           count(*) filter (where stock > 0)::int as "inStock",
           count(*) filter (where stock_product_is_low(company_id, id, stock))::int as "lowStock",
           -- A service has no stock: it is neither in stock nor out of it.
           count(*) filter (where stock = 0 and kind = 'goods')::int as "outOfStock",
           max(updated_at) as "lastUpdatedAt"
         from products
         where company_id = $1`,
        [companyId],
      ),
      pool.query<DashboardProduct>(
        `select p.id, p.sku, p.name, p.price, p.stock, p.status, p.kind, p.updated_at, c.name as category_name
         from products p
         left join categories c on c.id = p.category_id and c.company_id = p.company_id
         where p.company_id = $1
         order by p.updated_at desc
         limit 5`,
        [companyId],
      ),
      pool.query<DashboardImport>(
        `select id, file_name, status, success_rows, error_rows, created_at
         from imports
         where company_id = $1
         order by created_at desc
         limit 5`,
        [companyId],
      ),
    ]);

    return {
      stats: statsResult.rows[0],
      recentProducts: productsResult.rows,
      recentImports: importsResult.rows,
    };
  });
}
