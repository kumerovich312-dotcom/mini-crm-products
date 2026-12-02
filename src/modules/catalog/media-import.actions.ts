"use server";

import { stat } from "node:fs/promises";

import { getPool } from "@/lib/db/pool";
import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { makeWebpCopies } from "@/lib/media-images";
import { IMPORT_SKUS_PER_REQUEST, MAX_ARCHIVE_PHOTO_MB, MAX_PRODUCT_PHOTOS } from "@/modules/catalog/import-columns";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";

// Photos from a ZIP archive (import page, last step). The archive is read in the browser; each photo
// goes through /api/media/upload into the product's folder, then attachImportedPhotos adds the
// uploaded files of one product to its gallery in one go, with one entry in the action log.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PhotoArchiveProduct = {
  id: string;
  sku: string;
  name: string;
  /** Photos the product has now. */
  photoCount: number;
};

/**
 * Products for the archive's names: by product SKU and by variant SKU (a photo named after a
 * size or colour SKU goes to its product), any case. Keys of the result are the upper-cased names.
 */
export async function findProductsForPhotos(
  names: string[],
): Promise<ActionResult<{ companyId: string; products: Record<string, PhotoArchiveProduct> }>> {
  return runAction("Photo archive lookup error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    if (!Array.isArray(names) || names.length > IMPORT_SKUS_PER_REQUEST) throw new ActionError("Слишком много файлов за раз.");
    const keys = [
      ...new Set(names.map((name) => String(name ?? "").trim().toUpperCase()).filter((name) => name && name.length <= 100)),
    ];
    if (keys.length === 0) return { companyId, products: {} };

    const result = await getPool().query<{ key: string; id: string; sku: string; name: string; photo_count: number; by_variant: boolean }>(
      `with found as (
         select upper(p.sku) as key, p.id, false as by_variant
         from products p
         where p.company_id = $1 and upper(p.sku) = any($2::text[])
         union all
         select upper(v.sku), v.product_id, true
         from product_variants v
         where v.company_id = $1 and upper(v.sku) = any($2::text[]) and v.options <> '{}'::jsonb
       )
       select f.key, p.id, p.sku, p.name, f.by_variant,
              (select count(*)::int from product_media m
               where m.company_id = p.company_id and m.product_id = p.id and m.media_type = 'photo') as photo_count
       from found f
       join products p on p.id = f.id and p.company_id = $1
       order by f.by_variant, p.created_at`,
      [companyId, keys],
    );
    const products: Record<string, PhotoArchiveProduct> = {};
    for (const row of result.rows) {
      products[row.key] ??= { id: row.id, sku: row.sku, name: row.name, photoCount: row.photo_count };
    }
    return { companyId, products };
  });
}

async function storedFileSize(path: string) {
  try {
    const info = await stat(resolveMediaPath(path));
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/**
 * Adds photos already stored through /api/media/upload to a product, after its current ones, or
 * instead of them (`replace`). At most MAX_PRODUCT_PHOTOS photos per product: extra files are left out.
 */
export async function attachImportedPhotos(input: {
  productId: string;
  paths: string[];
  replace: boolean;
}): Promise<ActionResult<{ added: number; removed: number; leftOut: number }>> {
  return runAction("Photo archive attach error", async () => {
    const context = await requirePermission("catalog.import");
    const { companyId } = context;
    const productId = String(input?.productId ?? "");
    if (!UUID_PATTERN.test(productId)) throw new ActionError("Товар не найден.", 404);
    if (!Array.isArray(input.paths) || input.paths.length === 0 || input.paths.length > MAX_PRODUCT_PHOTOS) {
      throw new ActionError("Некорректный список фото.");
    }

    const folder = `${companyId}/${productId}/`;
    const files: Array<{ path: string; fileName: string; size: number }> = [];
    for (const raw of input.paths) {
      const path = String(raw ?? "");
      const fileName = path.startsWith(folder) ? path.slice(folder.length) : "";
      if (!fileName || fileName.length > 255 || /[/\\\0]/.test(fileName) || fileName === "." || fileName === "..") {
        throw new ActionError("Некорректный путь к файлу.");
      }
      const size = await storedFileSize(path);
      if (size === null) throw new ActionError("Фото не найдено в хранилище. Загрузите архив ещё раз.", 404);
      if (size > MAX_ARCHIVE_PHOTO_MB * 1024 * 1024) throw new ActionError(`Фото больше ${MAX_ARCHIVE_PHOTO_MB} МБ.`);
      files.push({ path, fileName, size });
    }

    // Light WebP copies (1600 and 480 px); a file sharp cannot read is shown as uploaded.
    const prepared: Array<{ path: string; fileName: string; size: number; url: string; processedUrl: string; thumbnailUrl: string }> = [];
    for (const file of files) {
      const copies = await makeWebpCopies(file.path);
      const url = mediaPublicUrl(file.path);
      prepared.push({
        ...file,
        url,
        processedUrl: copies ? mediaPublicUrl(copies.processedPath) : url,
        thumbnailUrl: copies ? mediaPublicUrl(copies.thumbnailPath) : url,
      });
    }

    return withTransaction(async (client) => {
      const product = await client.query<{ name: string; sku: string }>(
        "select name, sku from products where id = $1 and company_id = $2 for update",
        [productId, companyId],
      );
      if (product.rowCount !== 1) throw new ActionError("Товар не найден. Возможно, его удалили.", 404);

      const removed =
        input.replace === true
          ? await client.query<{ file_name: string | null }>(
              `delete from product_media where company_id = $1 and product_id = $2 and media_type = 'photo'
               returning file_name`,
              [companyId, productId],
            )
          : { rows: [] as Array<{ file_name: string | null }> };

      const count = await client.query<{ count: number }>(
        "select count(*)::int as count from product_media where company_id = $1 and product_id = $2 and media_type = 'photo'",
        [companyId, productId],
      );
      const room = Math.max(0, MAX_PRODUCT_PHOTOS - (count.rows[0]?.count ?? 0));
      const toAdd = prepared.slice(0, room);

      for (const file of toAdd) {
        await client.query(
          `insert into product_media
             (company_id, product_id, media_type, original_url, processed_url, thumbnail_url,
              file_name, file_size_bytes, status, sort_order)
           values ($1, $2, 'photo', $3, $4, $5, $6, $7, 'ready',
                   (select coalesce(max(sort_order) + 1, 0) from product_media where product_id = $2 and company_id = $1))`,
          [companyId, productId, file.url, file.processedUrl, file.thumbnailUrl, file.fileName, file.size],
        );
      }

      if (toAdd.length > 0 || removed.rows.length > 0) {
        const { name, sku } = product.rows[0];
        await recordAudit(
          context,
          {
            action: "product.media_import",
            entityType: "product",
            entityId: productId,
            summary:
              `Фото из архива у товара «${name}» (${sku}): добавлено ${toAdd.length}` +
              (removed.rows.length > 0 ? `, заменено старых ${removed.rows.length}` : ""),
            details: {
              added: toAdd.map((file) => file.fileName),
              removed: removed.rows.map((row) => row.file_name),
            },
          },
          client,
        );
      }

      return { added: toAdd.length, removed: removed.rows.length, leftOut: prepared.length - toAdd.length };
    });
  });
}
