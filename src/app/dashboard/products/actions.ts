"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, type ActionResult } from "@/server/action";
import { listCategories, listCustomFields } from "@/server/catalog";
import { ActionError, CATALOG_EDITORS, MANAGERS, requireCompany, requireRole } from "@/server/context";
import type { Category, CustomField, Product, ProductCustomValue, ProductMedia } from "@/types/database";

export type ProductsPageData = {
  products: Product[];
  categories: Category[];
  customFields: CustomField[];
  media: ProductMedia[];
  customValues: ProductCustomValue[];
};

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

/** Everything the products table shows: products, categories, custom fields, media and field values. */
export async function loadProductsPage(): Promise<ActionResult<ProductsPageData>> {
  return runAction("Products list error", async () => {
    const { companyId } = await requireCompany();
    const pool = getPool();

    const [products, categories, customFields, media, customValues] = await Promise.all([
      pool.query<Product>("select * from products where company_id = $1 order by updated_at desc", [companyId]),
      listCategories(companyId),
      listCustomFields(companyId),
      pool.query<ProductMedia>(
        `select m.*
         from product_media m
         join products p on p.id = m.product_id and p.company_id = m.company_id
         where m.company_id = $1
         order by m.sort_order asc, m.created_at asc`,
        [companyId],
      ),
      pool.query<ProductCustomValue>(
        `select v.*
         from product_custom_values v
         join products p on p.id = v.product_id and p.company_id = v.company_id
         join custom_fields f on f.id = v.custom_field_id and f.company_id = v.company_id
         where v.company_id = $1`,
        [companyId],
      ),
    ]);

    return {
      products: products.rows,
      categories,
      customFields,
      media: media.rows,
      customValues: customValues.rows,
    };
  });
}

/**
 * Hides an active product (also removing it from the bot/API) or shows a hidden one again.
 * Drafts and out-of-stock products are never switched to active this way.
 */
export async function setProductHidden(productId: string, hidden: boolean): Promise<ActionResult<Product>> {
  return runAction("Product visibility error", async () => {
    const { companyId } = await requireRole(CATALOG_EDITORS);
    const id = cleanProductId(productId);

    const result = await getPool().query<Product>(
      hidden
        ? `update products set status = 'hidden', is_visible_in_api = false
           where id = $1 and company_id = $2 and status in ('active', 'hidden') returning *`
        : `update products set status = 'active'
           where id = $1 and company_id = $2 and status in ('active', 'hidden') returning *`,
      [id, companyId],
    );

    const product = result.rows[0];
    if (product) return product;
    if (!(await productExists(id, companyId))) throw new ActionError("Товар не найден.", 404);
    throw new ActionError("Черновик или товар без наличия нельзя случайно перевести в активный статус через скрытие.");
  });
}

/** Turns showing the product to the bot/API on or off. Hidden products and drafts must be activated first. */
export async function setProductApiVisibility(productId: string, visible: boolean): Promise<ActionResult<Product>> {
  return runAction("Product API visibility error", async () => {
    const { companyId } = await requireRole(CATALOG_EDITORS);
    const id = cleanProductId(productId);

    const result = await getPool().query<Product>(
      `update products set is_visible_in_api = $3
       where id = $1 and company_id = $2 and status not in ('hidden', 'draft') returning *`,
      [id, companyId, Boolean(visible)],
    );

    const product = result.rows[0];
    if (product) return product;
    if (!(await productExists(id, companyId))) throw new ActionError("Товар не найден.", 404);
    throw new ActionError("Сначала активируйте товар");
  });
}

/** Deletes a product; its media rows and custom field values are removed by the foreign key cascade. */
export async function deleteProduct(productId: string): Promise<ActionResult<null>> {
  return runAction("Product delete error", async () => {
    const { companyId } = await requireRole(MANAGERS);
    const id = cleanProductId(productId);

    const result = await getPool().query("delete from products where id = $1 and company_id = $2", [id, companyId]);
    if (result.rowCount !== 1) throw new ActionError("Товар не найден.", 404);
    return null;
  });
}
