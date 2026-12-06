"use server";

import { getPool } from "@/lib/db/pool";
import { listCustomFields } from "@/modules/catalog/queries";
import {
  listProductVariants,
  prepareVariantSkus,
  replaceProductVariants,
  type CleanVariantRow,
  type VariantSkuMode,
} from "@/modules/catalog/variants";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";
import type { Product } from "@/types/database";

// Product card: gallery order, photos of a variant value, copying a product and its history.
// Saving the card itself is in product-form.actions.ts.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "Товар не найден в текущей компании.";
const MAX_MEDIA_PER_PRODUCT = 50;
const HISTORY_LIMIT = 50;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export type ProductHistoryEntry = {
  id: string;
  createdAt: string;
  actorName: string;
  action: string;
  summary: string;
};

/**
 * New order of the product's photos and videos; the first photo becomes the main one.
 * `mediaIds` must list every file of the product exactly once.
 */
export async function reorderProductMedia(productId: string, mediaIds: string[]): Promise<ActionResult<null>> {
  return runAction("Product media order error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    if (!isUuid(productId)) throw new ActionError(NOT_FOUND, 404);
    if (!Array.isArray(mediaIds) || mediaIds.length > MAX_MEDIA_PER_PRODUCT || !mediaIds.every(isUuid)) {
      throw new ActionError("Некорректный порядок фото.");
    }

    await withTransaction(async (client) => {
      const product = await client.query<{ name: string; sku: string }>(
        "select name, sku from products where id = $1 and company_id = $2 for update",
        [productId, companyId],
      );
      if (!product.rows[0]) throw new ActionError(NOT_FOUND, 404);

      const current = await client.query<{ id: string; file_name: string | null; media_type: string }>(
        `select id, file_name, media_type from product_media
         where company_id = $1 and product_id = $2
         order by sort_order, created_at`,
        [companyId, productId],
      );
      const known = new Set(current.rows.map((row) => row.id));
      if (new Set(mediaIds).size !== mediaIds.length || mediaIds.length !== known.size || !mediaIds.every((id) => known.has(id))) {
        throw new ActionError("Фото товара изменились в другой вкладке. Обновите страницу.", 409);
      }
      const before = current.rows.map((row) => row.id).join(",");
      if (before === mediaIds.join(",")) return;

      await client.query(
        `update product_media m set sort_order = o.position - 1
         from unnest($3::uuid[]) with ordinality as o(id, position)
         where m.id = o.id and m.company_id = $1 and m.product_id = $2`,
        [companyId, productId, mediaIds],
      );
      const byId = new Map(current.rows.map((row) => [row.id, row]));
      const mainBefore = current.rows.find((row) => row.media_type === "photo");
      const mainAfter = mediaIds.map((id) => byId.get(id)).find((row) => row?.media_type === "photo");
      const mainChanged = mainBefore?.id !== mainAfter?.id;
      await recordAudit(
        context,
        {
          action: "product.media_order",
          entityType: "product",
          entityId: productId,
          summary:
            `Изменён порядок фото товара «${product.rows[0].name}» (${product.rows[0].sku})` +
            (mainChanged ? ", новое главное фото" : ""),
          details: mainChanged ? { main: { from: mainBefore?.file_name ?? null, to: mainAfter?.file_name ?? null } } : undefined,
        },
        client,
      );
    });
    return null;
  });
}

/**
 * Ties a photo to one value of a variant characteristic ("Цвет: чёрный"), or unties it (nulls).
 * The bot then sends this photo when the client asks about that variant.
 */
export async function setProductMediaOption(
  mediaId: string,
  fieldId: string | null,
  value: string | null,
): Promise<ActionResult<null>> {
  return runAction("Product media option error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    if (!isUuid(mediaId)) throw new ActionError("Фото не найдено.", 404);
    const tie = fieldId !== null && fieldId !== undefined && fieldId !== "";
    const cleanValue = tie ? String(value ?? "").trim() : null;
    if (tie && (!isUuid(fieldId) || !cleanValue)) throw new ActionError("Выберите вариант для фото.");

    await withTransaction(async (client) => {
      const media = await client.query<{ product_id: string; name: string; sku: string; option_value: string | null }>(
        `select m.product_id, p.name, p.sku, m.option_value
         from product_media m
         join products p on p.id = m.product_id and p.company_id = m.company_id
         where m.id = $1 and m.company_id = $2
         for update of m`,
        [mediaId, companyId],
      );
      const row = media.rows[0];
      if (!row) throw new ActionError("Фото не найдено.", 404);

      let label = "все варианты";
      if (tie) {
        // Only a value the product's variants really have: "чёрный" of this product's colours.
        const field = await client.query<{ name: string }>(
          `select f.name from custom_fields f
           where f.id = $1 and f.company_id = $2
             and exists (
               select 1 from product_variants v
               where v.company_id = $2 and v.product_id = $3 and v.options ->> f.id::text = $4
             )`,
          [fieldId, companyId, row.product_id, cleanValue],
        );
        if (!field.rows[0]) throw new ActionError("У товара нет такого варианта. Сохраните варианты и повторите.");
        label = `${field.rows[0].name}: ${cleanValue}`;
      }

      await client.query(
        "update product_media set option_field_id = $3, option_value = $4 where id = $1 and company_id = $2",
        [mediaId, companyId, tie ? fieldId : null, cleanValue],
      );
      await recordAudit(
        context,
        {
          action: "product.media_variant",
          entityType: "product",
          entityId: row.product_id,
          summary: `Фото товара «${row.name}» (${row.sku}) — для: ${label}`,
          details: { option: { from: row.option_value, to: cleanValue } },
        },
        client,
      );
    });
    return null;
  });
}

/**
 * A copy of the product to start a similar one: a draft with the next SKU, the same category,
 * prices, descriptions, characteristics and variants. New SKUs and barcodes, stock 0, no photos.
 * A service is copied as a service.
 */
export async function duplicateProduct(productId: string): Promise<ActionResult<{ id: string }>> {
  return runAction("Product duplicate error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    if (!isUuid(productId)) throw new ActionError(NOT_FOUND, 404);

    return withTransaction(async (client) => {
      const sourceResult = await client.query<Product & { variant_sku_mode: VariantSkuMode }>(
        `select p.*, c.variant_sku_mode
         from products p
         join companies c on c.id = p.company_id
         where p.id = $1 and p.company_id = $2`,
        [productId, companyId],
      );
      const source = sourceResult.rows[0];
      if (!source) throw new ActionError(NOT_FOUND, 404);

      const sku = (await client.query<{ sku: string }>("select catalog_next_sku($1) as sku", [companyId])).rows[0].sku;
      const name = `${source.name} (копия)`.slice(0, 500);
      const inserted = await client.query<{ id: string }>(
        // A copy of a service is a service, with its own rules of price and of the seller's percent.
        `insert into products
           (company_id, category_id, name, sku, price, status, description, keywords, is_visible_in_api,
            short_description, compare_at_price, seo_title, seo_description, show_on_site,
            kind, price_at_sale, in_sales_percent)
         values ($1, $2, $3, $4, $5, 'draft', $6, $7::text[], false, $8, $9, $10, $11, $12, $13, $14, $15)
         returning id`,
        [
          companyId,
          source.category_id,
          name,
          sku,
          source.price,
          source.description,
          source.keywords,
          source.short_description,
          source.compare_at_price,
          source.seo_title,
          source.seo_description,
          source.show_on_site,
          source.kind,
          source.price_at_sale,
          source.in_sales_percent,
        ],
      );
      const copyId = inserted.rows[0].id;

      await client.query(
        `insert into product_custom_values
           (company_id, product_id, custom_field_id, value_text, value_number, value_boolean, value_date)
         select company_id, $3, custom_field_id, value_text, value_number, value_boolean, value_date
         from product_custom_values
         where company_id = $1 and product_id = $2`,
        [companyId, productId, copyId],
      );

      const sourceVariants = await listProductVariants(client, companyId, productId);
      const fields = await listCustomFields(companyId, client);
      const fieldOrder = [...fields]
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ru"))
        .map((field) => field.id);
      const withOptions = sourceVariants.filter((variant) => Object.keys(variant.options).length > 0);

      let desired: CleanVariantRow[];
      if (withOptions.length > 0) {
        const axisIds = new Set(withOptions.flatMap((variant) => Object.keys(variant.options)));
        const variants = {
          axes: fields.filter((field) => axisIds.has(field.id)),
          rows: withOptions.map((variant) => ({
            id: null,
            options: variant.options,
            sku: "",
            price: variant.price,
            stock: 0,
            isActive: variant.is_active,
            barcode: null,
          })),
        };
        await prepareVariantSkus(client, companyId, copyId, sku, variants, source.variant_sku_mode);
        desired = variants.rows;
      } else {
        desired = [{ id: null, options: {}, sku, price: null, stock: 0, isActive: true, barcode: null }];
      }
      await replaceProductVariants(client, companyId, copyId, desired, fieldOrder);

      await recordAudit(
        context,
        {
          action: "product.create",
          entityType: "product",
          entityId: copyId,
          summary: `${source.kind === "service" ? "Создана услуга" : "Создан товар"} «${name}» (${sku}) — копия «${source.name}» (${source.sku})`,
          details: { copiedFrom: source.sku, variants: withOptions.length },
        },
        client,
      );
      return { id: copyId };
    });
  });
}

/** What happened to the product: price, stock, photos… from the action log, newest first. */
export async function getProductHistory(productId: string): Promise<ActionResult<ProductHistoryEntry[]>> {
  return runAction("Product history error", async () => {
    const { companyId } = await requirePermission("audit.view");
    if (!isUuid(productId)) return [];
    const result = await getPool().query<{
      id: string;
      created_at: Date;
      actor_name: string;
      action: string;
      summary: string;
    }>(
      `select id, created_at, actor_name, action, summary
       from audit_log
       where company_id = $1 and entity_type = 'product' and entity_id = $2
       order by created_at desc, id desc
       limit $3`,
      [companyId, productId, HISTORY_LIMIT],
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      createdAt: new Date(row.created_at).toISOString(),
      actorName: row.actor_name,
      action: row.action,
      summary: row.summary,
    }));
  });
}
