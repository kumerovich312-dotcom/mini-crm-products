"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, type ActionResult } from "@/server/action";
import { ActionError, requireCompany } from "@/server/context";
import { MAX_LABEL_PRODUCTS, type LabelTemplate } from "@/modules/catalog/label-templates";
import { listLabelTemplates } from "@/modules/catalog/queries";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import type { VariantOptions } from "@/types/database";

/** One label line: a product without variants, or one variant. */
export type LabelItem = {
  variantId: string;
  productId: string;
  productName: string;
  /** "38 / чёрный"; empty for a product without variants. */
  variantTitle: string;
  sku: string;
  barcode: string;
  /** The variant's own price or the product's. */
  price: number;
  stock: number;
  isActive: boolean;
};

export type LabelData = {
  companyName: string;
  currency: string;
  items: LabelItem[];
  /** The company's label templates, the default one first. */
  templates: LabelTemplate[];
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the label page prints for the given products: every variant with its SKU, barcode and price,
 * in the order the products were given; services get no labels. Any member of the company may print labels.
 */
export async function loadLabelData(productIds: string[]): Promise<ActionResult<LabelData>> {
  return runAction("Label data load error", async () => {
    const { companyId } = await requireCompany();
    if (!Array.isArray(productIds)) throw new ActionError("Товары не выбраны.");
    const ids = [...new Set(productIds.filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)))];
    if (ids.length === 0) throw new ActionError("Товары не выбраны.");
    if (ids.length > MAX_LABEL_PRODUCTS) {
      throw new ActionError(`За один раз можно напечатать этикетки не больше чем для ${MAX_LABEL_PRODUCTS} товаров.`);
    }

    const pool = getPool();
    const [company, variants, fields, templates] = await Promise.all([
      pool.query<{ name: string; currency: string }>("select name, currency from companies where id = $1", [companyId]),
      pool.query<{
        id: string;
        product_id: string;
        product_name: string;
        options: VariantOptions;
        sku: string;
        barcode: string;
        price: number;
        stock: number;
        is_active: boolean;
        is_service: boolean;
      }>(
        `select v.id, v.product_id, p.name as product_name, v.options, v.sku, v.barcode,
                coalesce(v.price, p.price) as price, v.stock, v.is_active, p.kind = 'service' as is_service
         from product_variants v
         join products p on p.id = v.product_id and p.company_id = v.company_id
         where v.company_id = $1 and v.product_id = any($2::uuid[])
         order by array_position($2::uuid[], v.product_id), v.sort_order, v.sku`,
        [companyId, ids],
      ),
      pool.query<{ id: string }>("select id from custom_fields where company_id = $1 order by sort_order, name", [
        companyId,
      ]),
      listLabelTemplates(companyId),
    ]);
    if (!company.rows[0]) throw new ActionError("Компания текущего пользователя не найдена.", 404);
    // A service is not on a shelf: no label. Chosen together with goods, it is just left out.
    const goods = variants.rows.filter((row) => !row.is_service);
    if (goods.length === 0 && variants.rows.length > 0) {
      throw new ActionError("Выбраны только услуги — этикетки печатают для товаров.");
    }

    const axisOrder = fields.rows.map((field) => field.id);
    return {
      companyName: company.rows[0].name,
      currency: company.rows[0].currency,
      templates,
      items: goods.map((row) => ({
        variantId: row.id,
        productId: row.product_id,
        productName: row.product_name,
        variantTitle: variantLabel(row.options, axisOrder),
        sku: row.sku,
        barcode: row.barcode,
        price: row.price,
        stock: row.stock,
        isActive: row.is_active,
      })),
    };
  });
}
