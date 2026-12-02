"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { listCategories, listCustomFields } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import type {
  Category,
  CustomField,
  Product,
  ProductCustomValue,
  ProductMedia,
  VariantOptions,
} from "@/types/database";

/** Variants of a product: how many sizes, colours… and which ones, and every barcode (for search). */
export type ProductVariantSummary = {
  productId: string;
  /** 0 for a product without variants. */
  count: number;
  /** "38, 39, 40" or "38 / чёрный, 39 / чёрный". */
  labels: string[];
  skus: string[];
  /** One for a product without variants, one per variant otherwise. */
  barcodes: string[];
};

export type ProductsPageData = {
  products: Product[];
  categories: Category[];
  customFields: CustomField[];
  media: ProductMedia[];
  customValues: ProductCustomValue[];
  variants: ProductVariantSummary[];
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

    const [products, categories, customFields, media, customValues, variantRows] = await Promise.all([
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
      pool.query<{ product_id: string; options: VariantOptions; sku: string; barcode: string }>(
        `select product_id, options, sku, barcode
         from product_variants
         where company_id = $1
         order by product_id, sort_order, sku`,
        [companyId],
      ),
    ]);

    const axisOrder = customFields.map((field) => field.id);
    const summaries = new Map<string, ProductVariantSummary>();
    for (const row of variantRows.rows) {
      const summary = summaries.get(row.product_id) ?? {
        productId: row.product_id,
        count: 0,
        labels: [],
        skus: [],
        barcodes: [],
      };
      summary.barcodes.push(row.barcode);
      if (Object.keys(row.options).length > 0) {
        summary.count += 1;
        summary.labels.push(variantLabel(row.options, axisOrder));
        summary.skus.push(row.sku);
      }
      summaries.set(row.product_id, summary);
    }

    return {
      products: products.rows,
      categories,
      customFields,
      media: media.rows,
      customValues: customValues.rows,
      variants: [...summaries.values()],
    };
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
