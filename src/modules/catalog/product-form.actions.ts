"use server";

import { stat } from "node:fs/promises";

import type { Pool, PoolClient } from "pg";

import { isAiConfigured } from "@/lib/ai/openai";
import { getPool } from "@/lib/db/pool";
import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { makeWebpCopies } from "@/lib/media-images";
import { SLUG_PATTERN } from "@/modules/catalog/category-tree";
import { MAX_DESCRIPTION_LENGTH, MAX_SHORT_DESCRIPTION_LENGTH } from "@/modules/catalog/rich-text";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { categoryFieldIds, listCategories, listCustomFields } from "@/modules/catalog/queries";
import { formatSku } from "@/modules/catalog/sku-format";
import { recordAudit, type AuditEntry } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { has } from "@/server/permissions";
import {
  barcodeProblem,
  cleanBarcode,
  formatQuantity,
  parseMoney,
  parseQuantity,
  type ProductVariantsInput,
} from "@/modules/catalog/variant-helpers";
import { postInitialStock } from "@/modules/stock/catalog-stock";
import {
  addMissingOptionValues,
  assertBarcodesFree,
  cleanVariantsInput,
  listProductVariants,
  missingOptionValues,
  prepareVariantSkus,
  replaceProductVariants,
  type CleanVariantRow,
  type VariantSkuMode,
} from "@/modules/catalog/variants";
import type {
  Category,
  CustomField,
  MediaType,
  Product,
  ProductCustomValue,
  ProductMedia,
  ProductKind,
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
  /** May create a category right from the card. */
  canCreateCategories: boolean;
  /** The SKU a new product would get now, e.g. ABC-00125 (shown as a hint; not reserved). */
  nextSku: string;
  /** How empty variant SKUs are filled: ABC-00125-38 or ABC-00125-1 (settings). */
  variantSkuMode: VariantSkuMode;
  /** The "История" tab: the product's entries of the action log. */
  canViewHistory: boolean;
  /** Shop currency for prices in the card and the client preview, e.g. "KGS". */
  currency: string;
  companyName: string;
  /** "Написать с ИИ": ready, shown as not connected (no OpenAI key on the server), or hidden (no right). */
  ai: "ready" | "not_configured" | null;
  /**
   * Warehouse rights in the card: see stock by point, fix it («Поправить»),
   * type the initial stock of a new product or variant (posted as «Оприходование»).
   */
  stock: { view: boolean; adjust: boolean; initial: boolean };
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
  /** Empty: the next SKU of the company (settings: prefix and counter). */
  sku: string;
  categoryId: string;
  price: string | number;
  /** Stock of a simple product; ignored when the product has variants. */
  stock: string | number;
  /**
   * Barcode of a simple product (variants carry their own). Not sent: keep the current one;
   * empty: the shop's own EAN-13 is given.
   */
  barcode?: string | null;
  status: ProductStatus;
  /** For the list and the bot, up to 300 characters. */
  shortDescription?: string;
  /** Full description in the short markup of rich-text.ts, up to 20 000 characters. */
  description: string;
  /** Crossed-out price; empty for none. */
  compareAtPrice?: string | number | null;
  /** Page address; empty: made from the name (and kept when the name changes later). */
  slug?: string;
  seoTitle?: string;
  seoDescription?: string;
  keywords: string[];
  /** "Для бота": the bot and the read-only API see the product. */
  showInApi: boolean;
  /** "На сайте": the shop's site shows the product. */
  showOnSite?: boolean;
  /** Values keyed by custom field id. Fields of other companies are ignored. */
  customValues: Record<string, string | boolean>;
  /** Sizes, colours…; null or no axes for a simple product. */
  variants?: ProductVariantsInput | null;
  /** «Товар / Услуга». Not sent by old clients: goods. A service has no stock, variants or barcode. */
  kind?: ProductKind;
  /** Services only: the cashier types the price at each sale. */
  priceAtSale?: boolean;
  /** Services only: false leaves the service out of the seller's percent. */
  inSalesPercent?: boolean;
};

export type ProductMediaInput = {
  productId: string;
  /** Path returned by /api/media/upload: `<companyId>/<productId>/<fileName>`. */
  path: string;
  mediaType: MediaType;
  /** Ignored: a new file goes to the end of the gallery. */
  sortOrder?: number;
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
const SKU_TAKEN_ERROR = "Такой артикул уже есть у другого товара.";
const MAX_SEO_TITLE_LENGTH = 120;
const MAX_SEO_DESCRIPTION_LENGTH = 300;
const MAX_SLUG_LENGTH = 100;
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

  const kind: ProductKind = input.kind === "service" ? "service" : "goods";
  const isService = kind === "service";

  // An empty value means 0.
  const price = parseMoney(input.price);
  if (price === null) throw new ActionError("Цена должна быть неотрицательным числом (не больше 2 знаков после запятой).");

  // A service has no stock: whatever the form sent is ignored.
  const stock = isService ? 0 : parseQuantity(input.stock);
  if (stock === null) throw new ActionError("Остаток должен быть неотрицательным числом (не больше 3 знаков после запятой).");

  const keywords = Array.isArray(input.keywords)
    ? [...new Set(input.keywords.filter((item): item is string => typeof item === "string").map((item) => item.trim()))].filter(
        Boolean,
      )
    : [];

  const canShowInApi = status === "active" || status === "out_of_stock";

  // A service keeps the code the database gave its one variant; the card does not show it.
  const barcode = isService || input.barcode === undefined || input.barcode === null ? null : cleanBarcode(input.barcode);
  const barcodeError = barcode === null ? null : barcodeProblem(barcode);
  if (barcodeError) throw new ActionError(barcodeError);

  const shortDescription = String(input.shortDescription ?? "").trim();
  if (shortDescription.length > MAX_SHORT_DESCRIPTION_LENGTH) {
    throw new ActionError(`Краткое описание — не длиннее ${MAX_SHORT_DESCRIPTION_LENGTH} символов.`);
  }
  const description = String(input.description ?? "").trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new ActionError("Полное описание — не длиннее 20 000 символов.");
  }

  const rawCompare = input.compareAtPrice;
  const compareAtPrice = rawCompare === undefined || rawCompare === null || String(rawCompare).trim() === "" ? null : parseMoney(rawCompare);
  if (compareAtPrice === null && rawCompare !== undefined && rawCompare !== null && String(rawCompare).trim() !== "") {
    throw new ActionError("Старая цена должна быть неотрицательным числом (не больше 2 знаков после запятой).");
  }

  const slug = String(input.slug ?? "").trim().toLowerCase();
  if (slug && (slug.length > MAX_SLUG_LENGTH || !SLUG_PATTERN.test(slug))) {
    throw new ActionError("Адрес страницы: латинские буквы, цифры и дефисы, например futbolka-oversayz.");
  }
  const seoTitle = String(input.seoTitle ?? "").trim();
  if (seoTitle.length > MAX_SEO_TITLE_LENGTH) throw new ActionError("SEO-заголовок — не длиннее 120 символов.");
  const seoDescription = String(input.seoDescription ?? "").trim();
  if (seoDescription.length > MAX_SEO_DESCRIPTION_LENGTH) {
    throw new ActionError("SEO-описание — не длиннее 300 символов.");
  }

  return {
    productId: optionalProductId(input.productId),
    name,
    sku: String(input.sku ?? "").trim().toUpperCase(),
    categoryId,
    price,
    stock,
    status,
    shortDescription: shortDescription || null,
    description: description || null,
    compareAtPrice,
    slug: slug || null,
    seoTitle: seoTitle || null,
    seoDescription: seoDescription || null,
    keywords,
    isVisibleInApi: canShowInApi ? input.showInApi === true : false,
    // Missing in old clients: keep showing the product on the site.
    showOnSite: input.showOnSite !== false,
    barcode,
    kind,
    priceAtSale: isService && input.priceAtSale === true,
    // Goods always count in the seller's percent.
    inSalesPercent: !isService || input.inSalesPercent !== false,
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

/**
 * The SKU the next product would get (catalog_next_sku() without using the number up):
 * the first of the next numbers that nobody has typed by hand. Also the variant SKU setting.
 */
async function companySkuRule(
  db: Pool | PoolClient,
  companyId: string,
): Promise<{ nextSku: string; variantSkuMode: VariantSkuMode }> {
  const company = await db.query<{
    sku_prefix: string;
    sku_number_digits: number;
    sku_next_number: number;
    variant_sku_mode: VariantSkuMode;
  }>("select sku_prefix, sku_number_digits, sku_next_number, variant_sku_mode from companies where id = $1", [
    companyId,
  ]);
  const row = company.rows[0];
  if (!row) return { nextSku: "", variantSkuMode: "values" };
  const candidates = Array.from({ length: 50 }, (_, index) =>
    formatSku(row.sku_prefix, row.sku_number_digits, row.sku_next_number + index),
  );
  const taken = await db.query<{ sku: string }>(
    `select sku from products where company_id = $1 and sku = any($2::text[])
     union
     select sku from product_variants where company_id = $1 and sku = any($2::text[])`,
    [companyId, candidates],
  );
  const used = new Set(taken.rows.map((item) => item.sku));
  return {
    nextSku: candidates.find((sku) => !used.has(sku)) ?? candidates[0],
    variantSkuMode: row.variant_sku_mode,
  };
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
  "name, sku, price, stock, status, category_id, short_description, description, compare_at_price, " +
  "slug, seo_title, seo_description, keywords, is_visible_in_api, show_on_site, kind, price_at_sale, in_sales_percent";
/** Long texts: the log says "changed" instead of copying them. */
const TEXT_COLUMNS = new Set(["short_description", "description", "seo_description"]);

type AuditedProductFields = {
  name: string;
  sku: string;
  price: number;
  stock: number;
  status: string;
  category_id: string | null;
  short_description: string | null;
  description: string | null;
  compare_at_price: number | null;
  slug: string;
  seo_title: string | null;
  seo_description: string | null;
  keywords: string[];
  is_visible_in_api: boolean;
  show_on_site: boolean;
  kind: ProductKind;
  price_at_sale: boolean;
  in_sales_percent: boolean;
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
  barcodeChange: { from: string; to: string } | null,
): AuditEntry {
  const label = `«${after.name}» (${after.sku})`;
  if (!before) {
    const details: Record<string, unknown> = {};
    if (variantCount > 0 && variantChange) details.variants = variantChange.to;
    if (barcodeChange) details.barcodes = barcodeChange.to;
    return {
      action: "product.create",
      entityType: "product",
      entityId: productId,
      summary:
        after.kind === "service"
          ? `Создана услуга ${label}, ${after.price_at_sale ? "цену вводит кассир" : `цена ${after.price}`}`
          : `Создан товар ${label}, цена ${after.price}, остаток ${after.stock}` +
            (variantCount > 0 ? `, вариантов: ${variantCount}` : ""),
      details: Object.keys(details).length > 0 ? details : undefined,
    };
  }

  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(after) as Array<keyof AuditedProductFields>) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    changes[key] = TEXT_COLUMNS.has(key) ? "изменено" : { from: before[key], to: after[key] };
  }
  if (variantChange) changes.variants = variantChange;
  if (barcodeChange) changes.barcodes = barcodeChange;

  const notes: string[] = [];
  if (changes.price) notes.push(`цена ${before.price} → ${after.price}`);
  if (changes.compare_at_price) notes.push(`старая цена ${before.compare_at_price ?? "—"} → ${after.compare_at_price ?? "—"}`);
  if (changes.stock) notes.push(`остаток ${before.stock} → ${after.stock}`);
  if (variantChange) notes.push("варианты");
  if (barcodeChange) notes.push("штрих-коды");
  if (changes.kind) notes.push(after.kind === "service" ? "товар стал услугой" : "услуга стала товаром");
  if (changes.price_at_sale) notes.push(after.price_at_sale ? "цену вводит кассир" : "цена из карточки");
  if (changes.in_sales_percent) notes.push(after.in_sales_percent ? "считается в проценте продавца" : "не считается в проценте продавца");
  return {
    action: "product.update",
    entityType: "product",
    entityId: productId,
    summary: `${after.kind === "service" ? "Изменена услуга" : "Изменён товар"} ${label}${notes.length ? `: ${notes.join(", ")}` : ""}`,
    details: { changes },
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Categories and custom field definitions for the product card form. */
export async function getProductFormData(): Promise<ActionResult<ProductFormData>> {
  return runAction("Product form data error", async () => {
    const context = await requireCompany();
    const { companyId } = context;
    const [categories, customFields, skuRule] = await Promise.all([
      listCategories(companyId),
      listCustomFields(companyId),
      companySkuRule(getPool(), companyId),
    ]);
    const company = await getPool().query<{ name: string; currency: string }>(
      "select name, currency from companies where id = $1",
      [companyId],
    );
    return {
      companyId,
      categories,
      customFields,
      canAddOptionValues: has(context, "catalog.structure"),
      canCreateCategories: has(context, "catalog.structure"),
      canViewHistory: has(context, "audit.view"),
      currency: company.rows[0]?.currency ?? "KGS",
      companyName: company.rows[0]?.name ?? "",
      ai: has(context, "catalog.ai") ? (isAiConfigured() ? "ready" : "not_configured") : null,
      stock: {
        view: has(context, "stock.view"),
        adjust: has(context, "stock.adjust"),
        initial: has(context, "stock.post"),
      },
      ...skuRule,
    };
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

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Characteristic ids the variants are said to differ by, before they are checked. */
function rawVariantAxes(raw: unknown): string[] {
  const axes = raw && typeof raw === "object" ? (raw as { axes?: unknown }).axes : undefined;
  return Array.isArray(axes) ? axes.filter((axis): axis is string => typeof axis === "string") : [];
}

/**
 * Creates or updates a product together with its keywords, custom field values and variants in
 * one transaction. An empty SKU gets the company's next number (catalog_next_sku()), an empty
 * barcode the shop's own EAN-13. Returns the saved id and SKU.
 * The product's stock is the total of its variants (kept by the database).
 */
export async function saveProduct(
  input: ProductSaveInput,
): Promise<ActionResult<{ id: string; sku: string; slug: string; notes: string[] }>> {
  return runAction("Product save error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    const value = cleanProductInput(input);
    const rawCustomValues: Record<string, unknown> =
      input.customValues && typeof input.customValues === "object" ? input.customValues : {};

    return withTransaction(async (client) => {
      const category = await client.query<{ variant_sku_mode: VariantSkuMode }>(
        `select c.variant_sku_mode
         from categories cat
         join companies c on c.id = cat.company_id
         where cat.id = $1 and cat.company_id = $2`,
        [value.categoryId, companyId],
      );
      if (!category.rows[0]) throw new ActionError("Выбранная категория не найдена в текущей компании.");
      const variantSkuMode = category.rows[0].variant_sku_mode;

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
        const next = await client.query<{ sku: string }>("select catalog_next_sku($1) as sku", [companyId]);
        sku = next.rows[0].sku;
      } else if (await isSkuTaken(client, companyId, sku, value.productId)) {
        throw new ActionError(SKU_TAKEN_ERROR, 409);
      }

      // Validate every custom value and the variants before writing anything.
      // Only the characteristics of the product's category are checked and written; values of the
      // others stay as they are (hidden), so moving a product back to its category brings them back.
      const fields = await listCustomFields(companyId, client);
      const applicable = await categoryFieldIds(companyId, value.categoryId, client);
      const fieldsById = new Map(fields.map((field) => [field.id, field]));
      for (const axisId of rawVariantAxes(input.variants)) {
        const field = fieldsById.get(axisId);
        if (field && !applicable.has(field.id)) {
          throw new ActionError(
            `Варианты различаются по характеристике «${field.name}», а она не относится к выбранной категории. ` +
              "Добавьте категорию в настройках характеристики или уберите варианты.",
          );
        }
      }
      if (value.kind === "service" && rawVariantAxes(input.variants).length > 0) {
        throw new ActionError("У услуги нет вариантов. Уберите варианты или сохраните карточку как товар.");
      }
      if (value.kind === "service" && before && before.kind !== "service") {
        // The database checks the same (products_kind_guard); here the reason is said in full.
        const state = await client.query<{ variants: number; on_hand: string | null; held: string | null; drafts: number }>(
          `select (select count(*)::int from product_variants v where v.company_id = $1 and v.product_id = $2 and v.options <> '{}'::jsonb) as variants,
                  (select sum(b.quantity) from stock_balances b join product_variants v on v.id = b.variant_id
                   where b.company_id = $1 and v.product_id = $2) as on_hand,
                  (select sum(b.reserved) from stock_balances b join product_variants v on v.id = b.variant_id
                   where b.company_id = $1 and v.product_id = $2) as held,
                  (select count(*)::int from stock_document_lines l
                   join stock_documents d on d.id = l.document_id and d.company_id = l.company_id
                   join product_variants v on v.id = l.variant_id
                   where l.company_id = $1 and v.product_id = $2 and d.status = 'draft' and d.kind not in ('sale', 'customer_return')) as drafts`,
          [companyId, value.productId],
        );
        const row = state.rows[0];
        if (row.variants > 0) throw new ActionError("У товара есть варианты — услугой он стать не может. Сначала уберите варианты.");
        if (Number(row.on_hand ?? 0) !== 0) {
          throw new ActionError(`На складе есть остаток этого товара (${formatQuantity(Number(row.on_hand))} шт). Спишите его документом — у услуги остатка нет.`);
        }
        if (Number(row.held ?? 0) !== 0) throw new ActionError("Товар держат в резерве заказы. Услугой он станет, когда заказы будут выданы или отменены.");
        if (row.drafts > 0) throw new ActionError("Товар стоит в черновике складского документа. Уберите его из черновика — услуги на склад не приходуют.");
      }
      const variants = cleanVariantsInput(input.variants, fields);
      const axisIds = new Set(variants?.axes.map((axis) => axis.id) ?? []);
      // A characteristic the variants differ by has no value of its own on the product.
      const customValues = fields.filter((field) => applicable.has(field.id)).map((field) => ({
        field,
        value: axisIds.has(field.id)
          ? ({ empty: true } as const)
          : cleanCustomValue(
              field,
              Object.prototype.hasOwnProperty.call(rawCustomValues, field.id) ? rawCustomValues[field.id] : undefined,
            ),
      }));
      const newOptionValues = variants ? missingOptionValues(variants) : [];
      if (newOptionValues.length > 0 && !has(context, "catalog.structure")) {
        const { field, values } = newOptionValues[0];
        throw new ActionError(
          `Значения ${values.map((item) => `«${item}»`).join(", ")} нет в списке «${field.name}». ` +
            "Новые значения добавляет владелец или администратор.",
        );
      }

      if (value.slug) {
        const taken = await client.query<{ name: string }>(
          "select name from products where company_id = $1 and slug = $2 and ($3::uuid is null or id <> $3::uuid)",
          [companyId, value.slug, value.productId],
        );
        if (taken.rows[0]) {
          throw new ActionError(`Адрес страницы «${value.slug}» уже у товара «${taken.rows[0].name}».`, 409);
        }
      }

      let productId: string;
      let slug: string;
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
          value.shortDescription,
          value.compareAtPrice,
          // Null: the database makes the address from the name (products_fill_slug).
          value.slug,
          value.seoTitle,
          value.seoDescription,
          value.showOnSite,
          value.kind,
          value.priceAtSale,
          value.inSalesPercent,
        ];
        // Stock is not written here: it lives in the variants (see replaceProductVariants below).
        const saved = value.productId
          ? await client.query<{ id: string; slug: string }>(
              `update products
               set category_id = $2, name = $3, sku = $4, price = $5, status = $6,
                   description = $7, keywords = $8::text[], is_visible_in_api = $9,
                   short_description = $10, compare_at_price = $11, slug = $12,
                   seo_title = $13, seo_description = $14, show_on_site = $15,
                   kind = $16, price_at_sale = $17, in_sales_percent = $18,
                   -- Saved by a person: the AI texts are checked.
                   ai_unchecked_at = null
               where id = $19 and company_id = $1
               returning id, slug`,
              [...params, value.productId],
            )
          : await client.query<{ id: string; slug: string }>(
              `insert into products
                 (company_id, category_id, name, sku, price, status, description, keywords, is_visible_in_api,
                  short_description, compare_at_price, slug, seo_title, seo_description, show_on_site,
                  kind, price_at_sale, in_sales_percent)
               values ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
               returning id, slug`,
              params,
            );
        if (!saved.rows[0]) throw new ActionError("Товар не найден в текущей компании.", 404);
        productId = saved.rows[0].id;
        slug = saved.rows[0].slug;
      } catch (error) {
        if ((error as { code?: unknown }).code === "23505") {
          const constraint = (error as { constraint?: unknown }).constraint;
          if (constraint === "products_company_slug_key") {
            throw new ActionError("Такой адрес страницы уже у другого товара. Впишите другой.", 409);
          }
          throw new ActionError(SKU_TAKEN_ERROR, 409);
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
        await prepareVariantSkus(client, companyId, productId, sku, variants, variantSkuMode);
        desired = variants.rows;
      } else {
        // A new product already got its own barcode when it was inserted: an empty field keeps it.
        const barcode = value.productId ? value.barcode : value.barcode || null;
        desired = [{ id: null, options: {}, sku, price: null, stock: value.stock, isActive: true, barcode }];
      }
      await assertBarcodesFree(
        client,
        companyId,
        productId,
        desired.map((row) => row.barcode),
      );
      // Labels in the log follow the characteristics' order, also for axes the product no longer uses.
      const fieldOrder = [...fields]
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ru"))
        .map((field) => field.id);
      const change = await replaceProductVariants(client, companyId, productId, desired, fieldOrder);

      // Stock typed for a new product or new variants comes in by «Оприходование» on the main point.
      const productIsNew = !value.productId;
      // When the product's old stock went to the first variant, nothing more is posted: it would count twice.
      const initial = (change.movedStock ? [] : change.rows)
        .filter((row) => (row.created || productIsNew) && row.requested > 0)
        .map((row) => ({ variantId: row.id, quantity: row.requested }));
      const posted = await postInitialStock(
        client,
        context,
        initial,
        productIsNew ? "Начальный остаток при создании товара" : "Начальный остаток новых вариантов",
      );
      const notes: string[] = [];
      if (posted) notes.push(`Начальный остаток оприходован на основную точку: ${posted}.`);
      if (change.movedStock) {
        notes.push(
          `Остаток ${formatQuantity(change.movedStock.quantity)} шт перешёл к варианту «${change.movedStock.to}». ` +
            "Разнесите его по вариантам инвентаризацией.",
        );
      }
      const stockRow = await client.query<{ stock: number }>("select stock from products where id = $1 and company_id = $2", [
        productId,
        companyId,
      ]);
      const totalStock = Number(stockRow.rows[0]?.stock ?? 0);

      const after: AuditedProductFields = {
        name: value.name,
        sku,
        price: value.price,
        stock: totalStock,
        status: value.status,
        category_id: value.categoryId,
        short_description: value.shortDescription,
        description: value.description,
        compare_at_price: value.compareAtPrice,
        slug,
        seo_title: value.seoTitle,
        seo_description: value.seoDescription,
        keywords: value.keywords,
        is_visible_in_api: value.isVisibleInApi,
        show_on_site: value.showOnSite,
        kind: value.kind,
        price_at_sale: value.priceAtSale,
        in_sales_percent: value.inSalesPercent,
      };
      await recordAudit(
        context,
        describeProductSave(productId, before, after, variants ? desired.length : 0, change.variants, change.barcodes),
        client,
      );

      return { id: productId, sku, slug, notes };
    });
  });
}

/**
 * Records a file already stored through /api/media/upload as a product photo or video.
 * The path must point into the company's folder for this product and the file must exist.
 */
export async function addProductMedia(input: ProductMediaInput): Promise<ActionResult<ProductMedia>> {
  return runAction("Product media insert error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;

    const productId = input?.productId;
    if (!isUuid(productId)) throw new ActionError("Товар не найден в текущей компании.", 404);

    const mediaType = input.mediaType;
    if (mediaType !== "photo" && mediaType !== "video") throw new ActionError("Неизвестный тип медиа.");

    const path = String(input.path ?? "");
    const folder = `${companyId}/${productId}/`;
    const fileName = path.startsWith(folder) ? path.slice(folder.length) : "";
    if (!fileName || fileName.length > 255 || /[/\\\0]/.test(fileName) || fileName === "." || fileName === "..") {
      throw new ActionError("Некорректный путь к файлу.");
    }

    const pool = getPool();
    const product = await pool.query<{ name: string; sku: string }>(
      "select name, sku from products where id = $1 and company_id = $2",
      [productId, companyId],
    );
    if (product.rowCount !== 1) throw new ActionError("Товар не найден в текущей компании.", 404);

    const count = await pool.query<{ count: number }>(
      "select count(*)::int as count from product_media where company_id = $1 and product_id = $2 and media_type = $3",
      [companyId, productId, mediaType],
    );
    if ((count.rows[0]?.count ?? 0) >= MEDIA_LIMITS[mediaType].max) throw new ActionError(MEDIA_LIMITS[mediaType].message);

    const fileSize = await storedFileSize(path);
    if (fileSize === null) throw new ActionError("Файл не найден в хранилище. Повторите загрузку.", 404);

    const url = mediaPublicUrl(path);
    // Photos get light WebP copies; a file sharp cannot read is shown as uploaded.
    const copies = mediaType === "photo" ? await makeWebpCopies(path) : null;
    const processedUrl = copies ? mediaPublicUrl(copies.processedPath) : url;
    const thumbnailUrl = copies ? mediaPublicUrl(copies.thumbnailPath) : mediaType === "photo" ? url : null;

    return withTransaction(async (client) => {
      // The new file goes to the end of the gallery; the first photo is the main one.
      const result = await client.query<ProductMedia>(
        `insert into product_media
           (company_id, product_id, media_type, original_url, processed_url, thumbnail_url,
            file_name, file_size_bytes, status, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'ready',
                 (select coalesce(max(sort_order) + 1, 0) from product_media where product_id = $2 and company_id = $1))
         returning *`,
        [companyId, productId, mediaType, url, processedUrl, thumbnailUrl, fileName, fileSize],
      );
      const label = `«${product.rows[0].name}» (${product.rows[0].sku})`;
      await recordAudit(
        context,
        {
          action: "product.media_add",
          entityType: "product",
          entityId: productId,
          summary: `${mediaType === "photo" ? "Добавлено фото" : "Добавлено видео"} товара ${label}`,
          details: { file: fileName },
        },
        client,
      );
      return result.rows[0];
    });
  });
}

/** Deletes a product_media row of the current company. Missing rows are treated as already removed. */
export async function removeProductMedia(mediaId: string): Promise<ActionResult<null>> {
  return runAction("Product media delete error", async () => {
    const context = await requirePermission("catalog.edit");
    const { companyId } = context;
    if (!isUuid(mediaId)) throw new ActionError("Медиа не найдено.", 404);

    await withTransaction(async (client) => {
      const removed = await client.query<{
        product_id: string;
        media_type: MediaType;
        file_name: string | null;
        name: string;
        sku: string;
      }>(
        `delete from product_media m
         using products p
         where m.id = $1 and m.company_id = $2 and p.id = m.product_id and p.company_id = m.company_id
         returning m.product_id, m.media_type, m.file_name, p.name, p.sku`,
        [mediaId, companyId],
      );
      const row = removed.rows[0];
      // Already removed (in another tab): nothing to log.
      if (!row) return;
      await recordAudit(
        context,
        {
          action: "product.media_remove",
          entityType: "product",
          entityId: row.product_id,
          summary: `${row.media_type === "photo" ? "Удалено фото" : "Удалено видео"} товара «${row.name}» (${row.sku})`,
          details: { file: row.file_name },
        },
        client,
      );
    });
    return null;
  });
}
