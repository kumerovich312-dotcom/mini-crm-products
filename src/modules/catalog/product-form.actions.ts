"use server";

import { randomInt } from "node:crypto";
import { stat } from "node:fs/promises";

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { getCompany, listCategories, listCustomFields } from "@/modules/catalog/queries";
import { recordAudit, type AuditEntry } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { can } from "@/server/permissions";
import { parseMoney, parseQuantity, type ProductVariantsInput } from "@/modules/catalog/variant-helpers";
import {
  addMissingOptionValues,
  cleanVariantsInput,
  listProductVariants,
  missingOptionValues,
  prepareVariantSkus,
  replaceProductVariants,
  type CleanVariantRow,
} from "@/modules/catalog/variants";
import type {
  Category,
  CustomField,
  MediaType,
  Product,
  ProductCustomValue,
  ProductMedia,
  ProductStatus,
  ProductVariant,
} from "@/types/database";

// ---------------------------------------------------------------------------
// Types shared with the product card form
// ---------------------------------------------------------------------------

export type ProductFormData = {
  /** The signed-in user's company; media files are stored under `<companyId>/<productId>/`. */
  companyId: string;
  categories: Category[];
  customFields: CustomField[];
  /** May type new values for variant characteristics (they are added to the characteristic's list). */
  canAddOptionValues: boolean;
};

export type ProductEditData = {
  /** null when the product does not exist in the current company. */
  product: Product | null;
  customValues: ProductCustomValue[];
  media: ProductMedia[];
  /** One variant without options for a simple product. */
  variants: ProductVariant[];
};

export type ProductSaveInput = {
  /** Set when editing an existing product; empty for a new one. */
  productId?: string | null;
  name: string;
  /** Empty to generate a new SKU on the server. */
  sku: string;
  categoryId: string;
  price: string | number;
  /** Stock of a simple product; ignored when the product has variants. */
  stock: string | number;
  status: ProductStatus;
  description: string;
  keywords: string[];
  showInApi: boolean;
  /** Values keyed by custom field id. Fields of other companies are ignored. */
  customValues: Record<string, string | boolean>;
  /** Sizes, colours…; null or no axes for a simple product. */
  variants?: ProductVariantsInput | null;
};

export type ProductMediaInput = {
  productId: string;
  /** Path returned by /api/media/upload: `<companyId>/<productId>/<fileName>`. */
  path: string;
  mediaType: MediaType;
  sortOrder: number;
};

// ---------------------------------------------------------------------------
// Validation helpers (not exported: a "use server" file may only export actions)
// ---------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_STATUSES: readonly ProductStatus[] = ["active", "hidden", "out_of_stock", "draft"];
const MEDIA_LIMITS: Record<MediaType, { max: number; message: string }> = {
  photo: { max: 10, message: "Можно загрузить не больше 10 фото." },
  video: { max: 3, message: "Можно загрузить не больше 3 видео." },
};
// numeric(12, 2) of custom number values holds values below 10^10.
const MAX_NUMERIC = 1e10;
const MAX_INTEGER = 2_147_483_647;
const SKU_ATTEMPTS = 20;
const SKU_GENERATION_ERROR = "Не удалось сгенерировать уникальный артикул, попробуйте ещё раз";
const CUSTOM_FIELDS_ERROR = "Проверьте пользовательские поля.";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function optionalProductId(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  if (!isUuid(value)) throw new ActionError("Товар не найден в текущей компании.", 404);
  return value;
}

function cleanProductInput(input: ProductSaveInput) {
  if (!input || typeof input !== "object") throw new ActionError("Некорректные данные товара.");

  const name = String(input.name ?? "").trim();
  if (!name) throw new ActionError("Название товара не должно быть пустым.");

  const categoryId = input.categoryId;
  if (!categoryId) throw new ActionError("Выберите категорию товара.");
  if (!isUuid(categoryId)) throw new ActionError("Выбранная категория не найдена в текущей компании.");

  const status = input.status;
  if (!PRODUCT_STATUSES.includes(status)) throw new ActionError("Некорректный статус товара.");

  // An empty value means 0.
  const price = parseMoney(input.price);
  if (price === null) throw new ActionError("Цена должна быть неотрицательным числом (не больше 2 знаков после запятой).");

  const stock = parseQuantity(input.stock);
  if (stock === null) throw new ActionError("Остаток должен быть неотрицательным числом (не больше 3 знаков после запятой).");

  const keywords = Array.isArray(input.keywords)
    ? [...new Set(input.keywords.filter((item): item is string => typeof item === "string").map((item) => item.trim()))].filter(
        Boolean,
      )
    : [];

  const canShowInApi = status === "active" || status === "out_of_stock";

  return {
    productId: optionalProductId(input.productId),
    name,
    sku: String(input.sku ?? "").trim().toUpperCase(),
    categoryId,
    price,
    stock,
    status,
    description: String(input.description ?? "").trim() || null,
    keywords,
    isVisibleInApi: canShowInApi ? input.showInApi === true : false,
  };
}

function getFieldOptions(field: CustomField) {
  if (!Array.isArray(field.options)) return [];
  return field.options.filter((option): option is string => typeof option === "string");
}

type CleanCustomValue =
  | { empty: true }
  | { empty: false; text: string | null; number: number | null; boolean: boolean | null };

/** Validates one custom field value the same way the form does; throws on bad input. */
function cleanCustomValue(field: CustomField, raw: unknown): CleanCustomValue {
  const isEmpty =
    field.field_type === "boolean" ? raw === undefined || raw === null : String(raw ?? "").trim() === "";

  if (isEmpty) {
    if (field.is_required) throw new ActionError(CUSTOM_FIELDS_ERROR);
    return { empty: true };
  }

  switch (field.field_type) {
    case "number": {
      const number = Number(raw);
      if (!Number.isFinite(number) || Math.abs(number) >= MAX_NUMERIC) throw new ActionError(CUSTOM_FIELDS_ERROR);
      return { empty: false, text: null, number, boolean: null };
    }
    case "boolean":
      return { empty: false, text: null, number: null, boolean: Boolean(raw) };
    case "select": {
      const text = String(raw).trim();
      if (!getFieldOptions(field).includes(text)) throw new ActionError(CUSTOM_FIELDS_ERROR);
      return { empty: false, text, number: null, boolean: null };
    }
    default:
      return { empty: false, text: String(raw).trim(), number: null, boolean: null };
  }
}

/** Size of a stored media file, or null when it does not exist (or the path is outside the media root). */
async function storedFileSize(path: string) {
  try {
    const info = await stat(resolveMediaPath(path));
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

function randomDigits(length: number) {
  return randomInt(0, 10 ** length)
    .toString()
    .padStart(length, "0");
}

/** A `<prefix>-<category code>-<digits>` SKU that no other product of the company uses, or null. */
async function findFreeSku(
  db: Pool | PoolClient,
  companyId: string,
  categoryCode: string,
  excludeProductId: string | null,
): Promise<string | null> {
  const company = await getCompany(companyId);
  const digits = [4, 5, 6].includes(company.sku_random_digits) ? company.sku_random_digits : 4;

  for (let attempt = 0; attempt < SKU_ATTEMPTS; attempt += 1) {
    const candidate = `${company.sku_prefix}-${categoryCode}-${randomDigits(digits)}`.toUpperCase();
    if (!(await isSkuTaken(db, companyId, candidate, excludeProductId))) return candidate;
  }

  return null;
}

/** A SKU is taken by another product or by a variant of another product. */
async function isSkuTaken(db: Pool | PoolClient, companyId: string, sku: string, excludeProductId: string | null) {
  const result = await db.query(
    `select 1 from products
     where company_id = $1 and sku = $2 and ($3::uuid is null or id <> $3::uuid)
     union all
     select 1 from product_variants
     where company_id = $1 and sku = $2 and ($3::uuid is null or product_id <> $3::uuid)
     limit 1`,
    [companyId, sku, excludeProductId],
  );
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Action log
// ---------------------------------------------------------------------------

const AUDITED_PRODUCT_COLUMNS =
  "name, sku, price, stock, status, category_id, description, keywords, is_visible_in_api";

type AuditedProductFields = {
  name: string;
  sku: string;
  price: number;
  stock: number;
  status: string;
  category_id: string | null;
  description: string | null;
  keywords: string[];
  is_visible_in_api: boolean;
};

/**
 * Log entry for a product save: what changed, with old and new values (the description only as
 * "changed"), and the variants before and after when they changed.
 */
function describeProductSave(
  productId: string,
  before: AuditedProductFields | null,
  after: AuditedProductFields,
  variantCount: number,
  variantChange: { from: string; to: string } | null,
): AuditEntry {
  const label = `«${after.name}» (${after.sku})`;
  if (!before) {
    return {
      action: "product.create",
      entityType: "product",
      entityId: productId,
      summary:
        `Создан товар ${label}, цена ${after.price}, остаток ${after.stock}` +
        (variantCount > 0 ? `, вариантов: ${variantCount}` : ""),
      details: variantCount > 0 && variantChange ? { variants: variantChange.to } : undefined,
    };
  }

  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(after) as Array<keyof AuditedProductFields>) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    changes[key] = key === "description" ? "изменено" : { from: before[key], to: after[key] };
  }
  if (variantChange) changes.variants = variantChange;

  const notes: string[] = [];
  if (changes.price) notes.push(`цена ${before.price} → ${after.price}`);
  if (changes.stock) notes.push(`остаток ${before.stock} → ${after.stock}`);
  if (variantChange) notes.push("варианты");
  return {
    action: "product.update",
    entityType: "product",
    entityId: productId,
    summary: `Изменён товар ${label}${notes.length ? `: ${notes.join(", ")}` : ""}`,
    details: { changes },
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Categories and custom field definitions for the product card form. */
export async function getProductFormData(): Promise<ActionResult<ProductFormData>> {
  return runAction("Product form data error", async () => {
    const { companyId, role } = await requireCompany();
    const [categories, customFields] = await Promise.all([listCategories(companyId), listCustomFields(companyId)]);
    return { companyId, categories, customFields, canAddOptionValues: can(role, "catalog.structure") };
  });
}

/** The product with its custom field values and media, scoped to the current company. */
export async function getProductForEdit(productId: string): Promise<ActionResult<ProductEditData>> {
  return runAction("Product form product load error", async () => {
    const { companyId } = await requireCompany();
    const empty: ProductEditData = { product: null, customValues: [], media: [], variants: [] };
    if (!isUuid(productId)) return empty;

    const pool = getPool();
    const productResult = await pool.query<Product>("select * from products where id = $1 and company_id = $2", [
      productId,
      companyId,
    ]);
    const product = productResult.rows[0];
    if (!product) return empty;

    const [customValues, media, variants] = await Promise.all([
      pool.query<ProductCustomValue>(
        "select * from product_custom_values where company_id = $1 and product_id = $2",
        [companyId, productId],
      ),
      pool.query<ProductMedia>(
        `select * from product_media
         where company_id = $1 and product_id = $2
         order by sort_order asc, created_at asc`,
        [companyId, productId],
      ),
      listProductVariants(pool, companyId, productId),
    ]);

    return { product, customValues: customValues.rows, media: media.rows, variants };
  });
}

/**
 * Generates a SKU for the category that is free within the company.
 * `excludeProductId` lets the product being edited keep a SKU it already owns.
 */
export async function generateProductSku(
  categoryId: string,
  excludeProductId?: string | null,
): Promise<ActionResult<string>> {
  return runAction("Product SKU generation error", async () => {
    const { companyId } = await requireCompany();
    if (!isUuid(categoryId)) throw new ActionError("Выбранная категория не найдена в текущей компании.");
    const excludeId = optionalProductId(excludeProductId);

    const pool = getPool();
    const category = await pool.query<{ code: string }>("select code from categories where id = $1 and company_id = $2", [
      categoryId,
      companyId,
    ]);
    if (!category.rows[0]) throw new ActionError("Выбранная категория не найдена в текущей компании.");

    const sku = await findFreeSku(pool, companyId, category.rows[0].code, excludeId);
    if (!sku) throw new ActionError(SKU_GENERATION_ERROR);
    return sku;
  });
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Creates or updates a product together with its keywords, custom field values and variants in
 * one transaction. Checks (or generates) the SKU on the server. Returns the saved id and SKU.
 * The product's stock is the total of its variants (kept by the database).
 */
export async function saveProduct(input: ProductSaveInput): Promise<ActionResult<{ id: string; sku: string }>> {
  return runAction("Product save error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    const value = cleanProductInput(input);
    const rawCustomValues: Record<string, unknown> =
      input.customValues && typeof input.customValues === "object" ? input.customValues : {};

    return withTransaction(async (client) => {
      const category = await client.query<{ code: string }>(
        "select code from categories where id = $1 and company_id = $2",
        [value.categoryId, companyId],
      );
      if (!category.rows[0]) throw new ActionError("Выбранная категория не найдена в текущей компании.");

      let before: AuditedProductFields | null = null;
      if (value.productId) {
        const existing = await client.query<AuditedProductFields>(
          `select ${AUDITED_PRODUCT_COLUMNS} from products where id = $1 and company_id = $2 for update`,
          [value.productId, companyId],
        );
        if (existing.rowCount !== 1) throw new ActionError("Товар не найден в текущей компании.", 404);
        before = existing.rows[0];
      }

      let sku = value.sku;
      if (!sku) {
        const generated = await findFreeSku(client, companyId, category.rows[0].code, value.productId);
        if (!generated) throw new ActionError(SKU_GENERATION_ERROR);
        sku = generated;
      } else if (await isSkuTaken(client, companyId, sku, value.productId)) {
        throw new ActionError("SKU уже используется внутри компании.", 409);
      }

      // Validate every custom value and the variants before writing anything.
      const fields = await client.query<CustomField>("select * from custom_fields where company_id = $1", [companyId]);
      const variants = cleanVariantsInput(input.variants, fields.rows);
      const axisIds = new Set(variants?.axes.map((axis) => axis.id) ?? []);
      // A characteristic the variants differ by has no value of its own on the product.
      const customValues = fields.rows.map((field) => ({
        field,
        value: axisIds.has(field.id)
          ? ({ empty: true } as const)
          : cleanCustomValue(
              field,
              Object.prototype.hasOwnProperty.call(rawCustomValues, field.id) ? rawCustomValues[field.id] : undefined,
            ),
      }));
      const newOptionValues = variants ? missingOptionValues(variants) : [];
      if (newOptionValues.length > 0 && !can(context.role, "catalog.structure")) {
        const { field, values } = newOptionValues[0];
        throw new ActionError(
          `Значения ${values.map((item) => `«${item}»`).join(", ")} нет в списке «${field.name}». ` +
            "Новые значения добавляет владелец или администратор.",
        );
      }

      let productId: string;
      try {
        const params = [
          companyId,
          value.categoryId,
          value.name,
          sku,
          value.price,
          value.status,
          value.description,
          value.keywords,
          value.isVisibleInApi,
        ];
        // Stock is not written here: it lives in the variants (see replaceProductVariants below).
        const saved = value.productId
          ? await client.query<{ id: string }>(
              `update products
               set category_id = $2, name = $3, sku = $4, price = $5, status = $6,
                   description = $7, keywords = $8::text[], is_visible_in_api = $9
               where id = $10 and company_id = $1
               returning id`,
              [...params, value.productId],
            )
          : await client.query<{ id: string }>(
              `insert into products
                 (company_id, category_id, name, sku, price, status, description, keywords, is_visible_in_api)
               values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)
               returning id`,
              params,
            );
        if (!saved.rows[0]) throw new ActionError("Товар не найден в текущей компании.", 404);
        productId = saved.rows[0].id;
      } catch (error) {
        if ((error as { code?: unknown }).code === "23505") {
          throw new ActionError("SKU уже используется внутри компании.", 409);
        }
        throw error;
      }

      for (const { field, value: fieldValue } of customValues) {
        if (fieldValue.empty) {
          await client.query(
            "delete from product_custom_values where company_id = $1 and product_id = $2 and custom_field_id = $3",
            [companyId, productId, field.id],
          );
          continue;
        }

        await client.query(
          `insert into product_custom_values
             (company_id, product_id, custom_field_id, value_text, value_number, value_boolean, value_date)
           values ($1, $2, $3, $4, $5, $6, null)
           on conflict (product_id, custom_field_id) do update
             set value_text = excluded.value_text,
                 value_number = excluded.value_number,
                 value_boolean = excluded.value_boolean,
                 value_date = null
             where product_custom_values.company_id = excluded.company_id`,
          [companyId, productId, field.id, fieldValue.text, fieldValue.number, fieldValue.boolean],
        );
      }

      if (newOptionValues.length > 0) await addMissingOptionValues(client, context, newOptionValues);

      let desired: CleanVariantRow[];
      if (variants) {
        await prepareVariantSkus(client, companyId, productId, sku, variants);
        desired = variants.rows;
      } else {
        desired = [{ id: null, options: {}, sku, price: null, stock: value.stock, isActive: true }];
      }
      // Labels in the log follow the characteristics' order, also for axes the product no longer uses.
      const fieldOrder = [...fields.rows]
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ru"))
        .map((field) => field.id);
      const variantChange = await replaceProductVariants(client, companyId, productId, desired, fieldOrder);
      const totalStock = Math.round(desired.reduce((sum, row) => sum + row.stock, 0) * 1000) / 1000;

      const after: AuditedProductFields = {
        name: value.name,
        sku,
        price: value.price,
        stock: totalStock,
        status: value.status,
        category_id: value.categoryId,
        description: value.description,
        keywords: value.keywords,
        is_visible_in_api: value.isVisibleInApi,
      };
      await recordAudit(
        context,
        describeProductSave(productId, before, after, variants ? desired.length : 0, variantChange),
        client,
      );

      return { id: productId, sku };
    });
  });
}

/**
 * Records a file already stored through /api/media/upload as a product photo or video.
 * The path must point into the company's folder for this product and the file must exist.
 */
export async function addProductMedia(input: ProductMediaInput): Promise<ActionResult<ProductMedia>> {
  return runAction("Product media insert error", async () => {
    const { companyId } = await requirePermission("catalog.edit");

    const productId = input?.productId;
    if (!isUuid(productId)) throw new ActionError("Товар не найден в текущей компании.", 404);

    const mediaType = input.mediaType;
    if (mediaType !== "photo" && mediaType !== "video") throw new ActionError("Неизвестный тип медиа.");

    const sortOrder = Number(input.sortOrder);
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > MAX_INTEGER) {
      throw new ActionError("Порядок медиа должен быть целым неотрицательным числом.");
    }

    const path = String(input.path ?? "");
    const folder = `${companyId}/${productId}/`;
    const fileName = path.startsWith(folder) ? path.slice(folder.length) : "";
    if (!fileName || fileName.length > 255 || /[/\\\0]/.test(fileName) || fileName === "." || fileName === "..") {
      throw new ActionError("Некорректный путь к файлу.");
    }

    const pool = getPool();
    const product = await pool.query("select id from products where id = $1 and company_id = $2", [productId, companyId]);
    if (product.rowCount !== 1) throw new ActionError("Товар не найден в текущей компании.", 404);

    const count = await pool.query<{ count: number }>(
      "select count(*)::int as count from product_media where company_id = $1 and product_id = $2 and media_type = $3",
      [companyId, productId, mediaType],
    );
    if ((count.rows[0]?.count ?? 0) >= MEDIA_LIMITS[mediaType].max) throw new ActionError(MEDIA_LIMITS[mediaType].message);

    const fileSize = await storedFileSize(path);
    if (fileSize === null) throw new ActionError("Файл не найден в хранилище. Повторите загрузку.", 404);

    const url = mediaPublicUrl(path);
    const result = await pool.query<ProductMedia>(
      `insert into product_media
         (company_id, product_id, media_type, original_url, processed_url, thumbnail_url,
          file_name, file_size_bytes, status, sort_order)
       values ($1, $2, $3, $4, $4, $5, $6, $7, 'ready', $8)
       returning *`,
      [companyId, productId, mediaType, url, mediaType === "photo" ? url : null, fileName, fileSize, sortOrder],
    );
    return result.rows[0];
  });
}

/** Deletes a product_media row of the current company. Missing rows are treated as already removed. */
export async function removeProductMedia(mediaId: string): Promise<ActionResult<null>> {
  return runAction("Product media delete error", async () => {
    const { companyId } = await requirePermission("catalog.edit");
    if (!isUuid(mediaId)) throw new ActionError("Медиа не найдено.", 404);

    await getPool().query("delete from product_media where id = $1 and company_id = $2", [mediaId, companyId]);
    return null;
  });
}
