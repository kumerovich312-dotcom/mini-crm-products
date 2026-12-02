// Server-side handling of product variants for the product card (no "use server": internal helpers).
// Every product has at least one variant; a simple product has one without options.

import type { PoolClient } from "pg";

import { variantsWithStockHistory } from "@/modules/stock/catalog-stock";
import { recordAudit } from "@/server/audit";
import { ActionError, type CompanyContext } from "@/server/context";
import {
  MAX_OPTION_VALUE_LENGTH,
  MAX_SKU_LENGTH,
  MAX_VARIANT_AXES,
  MAX_VARIANTS,
  barcodeProblem,
  cleanBarcode,
  formatQuantity,
  parseMoney,
  parseQuantity,
  variantLabel,
  variantOptionsKey,
  variantSkuSuffix,
} from "@/modules/catalog/variant-helpers";
import type { CustomField, ProductVariant, VariantOptions } from "@/types/database";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CleanVariantRow = {
  id: string | null;
  options: VariantOptions;
  /** Empty until prepareVariantSkus() fills it. */
  sku: string;
  price: number | null;
  /** Initial stock of a new variant (posted as «Оприходование»); ignored for existing ones. */
  stock: number;
  isActive: boolean;
  /**
   * null: keep the variant's barcode (a new variant gets the shop's own one);
   * "": give it a new own barcode; otherwise the typed code (manufacturer's EAN).
   */
  barcode: string | null;
};

/** How variant SKUs end (companies.variant_sku_mode). */
export type VariantSkuMode = "values" | "number";

export type CleanVariants = {
  axes: CustomField[];
  rows: CleanVariantRow[];
};

function fieldOptions(field: CustomField): string[] {
  return Array.isArray(field.options) ? field.options.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Checks the variants block of the product card. null means a simple product (no variants).
 * Axes must be "select" characteristics of the company; values outside their lists are allowed
 * and get added to the lists by addMissingOptionValues().
 */
export function cleanVariantsInput(raw: unknown, fields: CustomField[]): CleanVariants | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new ActionError("Некорректные данные вариантов.");
  const { axes: rawAxes, rows: rawRows } = raw as { axes?: unknown; rows?: unknown };
  if (!Array.isArray(rawAxes) || rawAxes.length === 0) return null;

  if (rawAxes.length > MAX_VARIANT_AXES) {
    throw new ActionError(`Варианты могут различаться не больше чем по ${MAX_VARIANT_AXES} характеристикам.`);
  }
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const axes = rawAxes.map((id) => {
    const field = typeof id === "string" ? fieldsById.get(id) : undefined;
    if (!field) throw new ActionError("Характеристика для вариантов не найдена. Обновите страницу.");
    if (field.field_type !== "select") {
      throw new ActionError(`«${field.name}» не подходит для вариантов: нужна характеристика со списком значений.`);
    }
    return field;
  });
  if (new Set(axes.map((axis) => axis.id)).size !== axes.length) {
    throw new ActionError("Характеристика для вариантов выбрана дважды.");
  }
  const axisIds = axes.map((axis) => axis.id);

  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new ActionError("Добавьте хотя бы один вариант или выключите варианты.");
  }
  if (rawRows.length > MAX_VARIANTS) throw new ActionError(`У одного товара может быть не больше ${MAX_VARIANTS} вариантов.`);

  const seenOptions = new Set<string>();
  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();
  const rows = rawRows.map((rawRow, index): CleanVariantRow => {
    const row = (rawRow && typeof rawRow === "object" ? rawRow : {}) as Record<string, unknown>;
    const rawOptions = (row.options && typeof row.options === "object" ? row.options : {}) as Record<string, unknown>;

    const options: VariantOptions = {};
    for (const axis of axes) {
      const value = typeof rawOptions[axis.id] === "string" ? (rawOptions[axis.id] as string).trim() : "";
      if (!value) throw new ActionError(`Вариант ${index + 1}: укажите «${axis.name}».`);
      if (value.length > MAX_OPTION_VALUE_LENGTH) {
        throw new ActionError(`Вариант ${index + 1}: значение «${axis.name}» длиннее ${MAX_OPTION_VALUE_LENGTH} символов.`);
      }
      options[axis.id] = value;
    }
    const label = variantLabel(options, axisIds);
    const key = variantOptionsKey(options);
    if (seenOptions.has(key)) throw new ActionError(`Вариант «${label}» указан дважды.`);
    seenOptions.add(key);

    const sku = String(row.sku ?? "").trim().toUpperCase();
    if (sku.length > MAX_SKU_LENGTH) throw new ActionError(`Артикул варианта «${label}» длиннее ${MAX_SKU_LENGTH} символов.`);
    if (sku) {
      if (seenSkus.has(sku)) throw new ActionError(`Артикул ${sku} указан у двух вариантов.`);
      seenSkus.add(sku);
    }

    let price: number | null = null;
    if (row.price !== null && row.price !== undefined && String(row.price).trim() !== "") {
      price = parseMoney(row.price);
      if (price === null) throw new ActionError(`Цена варианта «${label}» должна быть неотрицательным числом.`);
    }

    const stock = parseQuantity(row.stock);
    if (stock === null) {
      throw new ActionError(`Остаток варианта «${label}» должен быть неотрицательным числом (не больше 3 знаков после запятой).`);
    }

    const id = row.id === null || row.id === undefined || row.id === "" ? null : row.id;
    if (id !== null && !(typeof id === "string" && UUID_PATTERN.test(id))) {
      throw new ActionError("Вариант не найден. Обновите страницу.");
    }

    const barcode = row.barcode === undefined || row.barcode === null ? null : cleanBarcode(row.barcode);
    const barcodeError = barcode === null ? null : barcodeProblem(barcode);
    if (barcodeError) throw new ActionError(`Вариант «${label}»: ${barcodeError}`);
    if (barcode) {
      if (seenBarcodes.has(barcode)) throw new ActionError(`Штрих-код ${barcode} указан у двух вариантов.`);
      seenBarcodes.add(barcode);
    }

    return { id, options, sku, price, stock, isActive: row.isActive !== false, barcode };
  });

  return { axes, rows };
}

/** Values typed in the card that are not yet in the characteristic's list. */
export function missingOptionValues(variants: CleanVariants): Array<{ field: CustomField; values: string[] }> {
  return variants.axes
    .map((field) => {
      const known = new Set(fieldOptions(field));
      const values = [...new Set(variants.rows.map((row) => row.options[field.id]))].filter((value) => !known.has(value));
      return { field, values };
    })
    .filter((item) => item.values.length > 0);
}

/** Adds new values to the characteristics' lists, so they appear in filters and next time in the card. */
export async function addMissingOptionValues(
  client: PoolClient,
  context: CompanyContext,
  missing: Array<{ field: CustomField; values: string[] }>,
) {
  for (const { field, values } of missing) {
    const locked = await client.query<{ options: unknown }>(
      "select options from custom_fields where id = $1 and company_id = $2 for update",
      [field.id, context.companyId],
    );
    if (locked.rowCount !== 1) throw new ActionError("Характеристика для вариантов не найдена. Обновите страницу.");
    const before = Array.isArray(locked.rows[0].options)
      ? locked.rows[0].options.filter((item): item is string => typeof item === "string")
      : [];
    const added = values.filter((value) => !before.includes(value));
    if (added.length === 0) continue;
    const after = [...before, ...added];

    await client.query("update custom_fields set options = $3::jsonb where id = $1 and company_id = $2", [
      field.id,
      context.companyId,
      JSON.stringify(after),
    ]);
    await recordAudit(
      context,
      {
        action: "custom_field.update",
        entityType: "custom_field",
        entityId: field.id,
        summary: `В поле «${field.name}» добавлены значения: ${added.join(", ")}`,
        details: { changes: { options: { from: before, to: after } } },
      },
      client,
    );
  }
}

/** SKUs already used by other products or by variants of other products. */
async function takenSkus(client: PoolClient, companyId: string, productId: string | null, skus: string[]) {
  if (skus.length === 0) return new Set<string>();
  const result = await client.query<{ sku: string }>(
    `select sku from products
     where company_id = $1 and sku = any($2::text[]) and ($3::uuid is null or id <> $3::uuid)
     union
     select sku from product_variants
     where company_id = $1 and sku = any($2::text[]) and ($3::uuid is null or product_id <> $3::uuid)`,
    [companyId, skus, productId],
  );
  return new Set(result.rows.map((row) => row.sku));
}

/**
 * Fills empty variant SKUs and checks that no SKU belongs to another product.
 * "values": <product SKU>-<values>, ABC-00124-38 (a taken one gets a number: ABC-00124-38-2).
 * "number": <product SKU>-<n>, ABC-00124-1, -2, … skipping numbers in use.
 */
export async function prepareVariantSkus(
  client: PoolClient,
  companyId: string,
  productId: string | null,
  productSku: string,
  variants: CleanVariants,
  mode: VariantSkuMode,
) {
  const axisIds = variants.axes.map((axis) => axis.id);
  const own = variants.rows.filter((row) => row.sku).map((row) => row.sku);
  const taken = await takenSkus(client, companyId, productId, own);
  const takenOwn = own.find((sku) => taken.has(sku));
  if (takenOwn) throw new ActionError(`Артикул ${takenOwn} уже есть у другого товара.`);

  const used = new Set(own);
  let pending = variants.rows.filter((row) => !row.sku);

  if (mode === "number") {
    let next = 1;
    for (let attempt = 0; pending.length > 0 && attempt < 5; attempt += 1) {
      const proposals = pending.map((row) => {
        while (used.has(`${productSku}-${next}`)) next += 1;
        const candidate = `${productSku}-${next}`.slice(0, MAX_SKU_LENGTH);
        used.add(candidate);
        return { row, candidate };
      });
      const takenNow = await takenSkus(
        client,
        companyId,
        productId,
        proposals.map((item) => item.candidate),
      );
      for (const { row, candidate } of proposals) if (!takenNow.has(candidate)) row.sku = candidate;
      pending = pending.filter((row) => !row.sku);
    }
    if (pending.length > 0) throw new ActionError("Не удалось придумать артикулы вариантам. Впишите их вручную.");
    return;
  }

  for (let attempt = 1; pending.length > 0 && attempt <= 5; attempt += 1) {
    const proposals = pending.map((row) => {
      const suffix = variantSkuSuffix(row.options, axisIds) || String(variants.rows.indexOf(row) + 1);
      let candidate = `${productSku}-${suffix}${attempt > 1 ? `-${attempt}` : ""}`.slice(0, MAX_SKU_LENGTH);
      // Two rows whose values slugify the same ("Чёрный" and "черный") would clash.
      for (let n = 2; used.has(candidate) && n < 100; n += 1) {
        candidate = `${productSku}-${suffix}-${n}`.slice(0, MAX_SKU_LENGTH);
      }
      used.add(candidate);
      return { row, candidate };
    });
    const takenNow = await takenSkus(
      client,
      companyId,
      productId,
      proposals.map((item) => item.candidate),
    );
    for (const { row, candidate } of proposals) {
      if (takenNow.has(candidate)) continue;
      row.sku = candidate;
    }
    pending = pending.filter((row) => !row.sku);
  }
  if (pending.length > 0) throw new ActionError("Не удалось придумать артикулы вариантам. Впишите их вручную.");
}

type ExistingVariant = Pick<
  ProductVariant,
  "id" | "sku" | "options" | "price" | "stock" | "is_active" | "sort_order" | "barcode"
>;

/** Barcodes typed in the card that another product already has. */
export async function assertBarcodesFree(
  client: PoolClient,
  companyId: string,
  productId: string,
  barcodes: Array<string | null>,
) {
  const codes = barcodes.filter((code): code is string => Boolean(code));
  if (codes.length === 0) return;
  const result = await client.query<{ barcode: string; name: string }>(
    `select v.barcode, p.name
     from product_variants v
     join products p on p.id = v.product_id and p.company_id = v.company_id
     where v.company_id = $1 and v.barcode = any($2::text[]) and v.product_id <> $3
     limit 1`,
    [companyId, codes, productId],
  );
  const taken = result.rows[0];
  if (taken) throw new ActionError(`Штрих-код ${taken.barcode} уже у товара «${taken.name}».`);
}

/** "38: 2000000000015; 39: 4006381333931", or just the code for a product without variants. */
function describeBarcodes(rows: ExistingVariant[], labelOrder: string[]): string {
  if (rows.length === 1 && Object.keys(rows[0].options).length === 0) return rows[0].barcode;
  const parts = rows.map((row) => `${variantLabel(row.options, labelOrder)}: ${row.barcode}`);
  const shown = parts.slice(0, 30).join("; ");
  return parts.length > 30 ? `${shown}; и ещё ${parts.length - 30}` : shown;
}

/** "38: 2 шт.; 39: 5 шт., цена 3600; 40: 0 шт., выключен" for the action log. */
function describeVariants(rows: ExistingVariant[], axisIds: string[]): string {
  if (rows.length === 1 && Object.keys(rows[0].options).length === 0) return "без вариантов";
  const parts = rows.map((row) => {
    const notes = [`${formatQuantity(row.stock)} шт.`];
    if (row.price !== null) notes.push(`цена ${row.price}`);
    if (!row.is_active) notes.push("выключен");
    return `${variantLabel(row.options, axisIds)} (${row.sku}): ${notes.join(", ")}`;
  });
  const shown = parts.slice(0, 30).join("; ");
  return parts.length > 30 ? `${shown}; и ещё ${parts.length - 30}` : shown;
}

type Change = { from: string; to: string } | null;

export type SavedVariantRow = {
  id: string;
  /** A row inserted now (not kept from before). */
  created: boolean;
  /** The stock typed for the row: the initial stock of a created one. */
  requested: number;
};

/**
 * Makes the product's variants exactly `desired` (the product row must already be locked or new).
 * Existing variants are kept by id, or by the same options, so their history stays with them.
 * Stock is never written here: it changes only by warehouse documents (the caller posts the initial
 * stock of created rows). A variant that was on the warehouse is not deleted; when a product that was
 * on the warehouse without variants gets them, its only variant becomes the first new one.
 * Returns the log text before and after for the variants and for their barcodes when they changed;
 * `labelOrder` orders the values in it.
 */
export async function replaceProductVariants(
  client: PoolClient,
  companyId: string,
  productId: string,
  desired: CleanVariantRow[],
  labelOrder: string[],
): Promise<{
  variants: Change;
  barcodes: Change;
  rows: SavedVariantRow[];
  movedStock: { quantity: number; to: string } | null;
}> {
  const existingResult = await client.query<ExistingVariant>(
    `select id, sku, options, price, stock, is_active, sort_order, barcode
     from product_variants
     where company_id = $1 and product_id = $2
     order by sort_order, sku
     for update`,
    [companyId, productId],
  );
  const existing = existingResult.rows;
  const byId = new Map(existing.map((row) => [row.id, row]));
  const byOptions = new Map(existing.map((row) => [variantOptionsKey(row.options), row]));
  const claimedIds = new Set(desired.map((row) => row.id).filter((id): id is string => Boolean(id)));

  const used = new Set<string>();
  const plan = desired.map((row, index) => {
    let match = row.id ? byId.get(row.id) : undefined;
    if (row.id && !match) throw new ActionError("Вариант не найден. Обновите страницу.");
    if (!match) {
      const sameOptions = byOptions.get(variantOptionsKey(row.options));
      if (sameOptions && !claimedIds.has(sameOptions.id) && !used.has(sameOptions.id)) match = sameOptions;
    }
    if (match) used.add(match.id);
    return { row, match, sortOrder: index };
  });

  let removed = existing.filter((row) => !used.has(row.id));
  const history = await variantsWithStockHistory(
    client,
    companyId,
    removed.map((row) => row.id),
  );
  // Variants are switched on for a product that was on the warehouse: its only variant, with its stock
  // and history, becomes the first new one — nothing appears or disappears on the warehouse.
  let movedStock: { quantity: number; to: string } | null = null;
  const simple = removed.length === 1 && Object.keys(removed[0].options).length === 0 ? removed[0] : null;
  const firstNew = plan.find((item) => !item.match);
  if (simple && history.has(simple.id) && firstNew) {
    firstNew.match = simple;
    used.add(simple.id);
    removed = [];
    const quantity = history.get(simple.id)?.quantity ?? 0;
    if (quantity > 0) movedStock = { quantity, to: variantLabel(firstNew.row.options, labelOrder) };
  }
  const blocked = removed.filter((row) => history.has(row.id));
  if (blocked.length > 0) {
    const names = blocked
      .slice(0, 3)
      .map((row) => `«${variantLabel(row.options, labelOrder)}»`)
      .join(", ");
    const more = blocked.length > 3 ? ` и ещё ${blocked.length - 3}` : "";
    const onHand = blocked.reduce((sum, row) => sum + (history.get(row.id)?.quantity ?? 0), 0);
    const turningOff = desired.length === 1 && Object.keys(desired[0].options).length === 0;
    if (turningOff) {
      throw new ActionError(
        `Варианты ${names}${more} уже были на складе — убрать варианты у товара нельзя. Выключите лишние варианты: они перестанут продаваться.`,
      );
    }
    throw new ActionError(
      onHand > 0
        ? `Вариант ${names}${more} есть на складе (${formatQuantity(onHand)} шт) — удалить его нельзя. Спишите или переместите остаток документом либо выключите вариант.`
        : `Вариант ${names}${more} уже был в складских документах — удалить его нельзя, только выключить (он перестанет продаваться).`,
    );
  }
  if (removed.length > 0) {
    await client.query("delete from product_variants where company_id = $1 and id = any($2::uuid[])", [
      companyId,
      removed.map((row) => row.id),
    ]);
  }

  // Barcodes as stored: an empty one in the card becomes the shop's own (database trigger).
  const finalBarcodes = new Map<number, string>();

  for (const { row, match, sortOrder } of plan) {
    if (!match) continue;
    const barcode = row.barcode === null ? match.barcode : row.barcode;
    const unchanged =
      match.sku === row.sku &&
      variantOptionsKey(match.options) === variantOptionsKey(row.options) &&
      match.price === row.price &&
      match.is_active === row.isActive &&
      match.sort_order === sortOrder &&
      match.barcode === barcode;
    if (unchanged) {
      finalBarcodes.set(sortOrder, match.barcode);
      continue;
    }
    const updated = await client.query<{ barcode: string }>(
      `update product_variants
       set sku = $3, options = $4::jsonb, price = $5, is_active = $6, sort_order = $7, barcode = $8
       where id = $1 and company_id = $2
       returning barcode`,
      [match.id, companyId, row.sku, JSON.stringify(row.options), row.price, row.isActive, sortOrder, barcode],
    );
    finalBarcodes.set(sortOrder, updated.rows[0].barcode);
  }

  const createdIds = new Map<number, string>();
  for (const { row, match, sortOrder } of plan) {
    if (match) continue;
    const inserted = await client.query<{ id: string; barcode: string }>(
      `insert into product_variants (company_id, product_id, sku, options, price, stock, is_active, sort_order, barcode)
       values ($1, $2, $3, $4::jsonb, $5, 0, $6, $7, $8)
       returning id, barcode`,
      [companyId, productId, row.sku, JSON.stringify(row.options), row.price, row.isActive, sortOrder, row.barcode || null],
    );
    finalBarcodes.set(sortOrder, inserted.rows[0].barcode);
    createdIds.set(sortOrder, inserted.rows[0].id);
  }

  const after: ExistingVariant[] = plan.map(({ row, match, sortOrder }) => ({
    id: match?.id ?? "",
    sku: row.sku,
    options: row.options,
    price: row.price,
    stock: match ? match.stock : row.stock,
    is_active: row.isActive,
    sort_order: sortOrder,
    barcode: finalBarcodes.get(sortOrder) ?? "",
  }));
  const variantsFrom = describeVariants(existing, labelOrder);
  const variantsTo = describeVariants(after, labelOrder);
  const barcodesFrom = describeBarcodes(existing, labelOrder);
  const barcodesTo = describeBarcodes(after, labelOrder);
  return {
    variants: variantsFrom === variantsTo ? null : { from: variantsFrom, to: variantsTo },
    barcodes: barcodesFrom === barcodesTo ? null : { from: barcodesFrom, to: barcodesTo },
    rows: plan.map(({ row, match, sortOrder }) => ({
      id: match?.id ?? createdIds.get(sortOrder) ?? "",
      created: !match,
      requested: row.stock,
    })),
    movedStock,
  };
}

/** Variants of one product in card order. */
export async function listProductVariants(client: Pick<PoolClient, "query">, companyId: string, productId: string) {
  const result = await client.query<ProductVariant>(
    `select * from product_variants
     where company_id = $1 and product_id = $2
     order by sort_order, sku`,
    [companyId, productId],
  );
  return result.rows;
}
