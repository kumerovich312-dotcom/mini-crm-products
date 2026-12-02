"use server";

import { randomInt } from "node:crypto";
import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { logAppError } from "@/lib/errors";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { getCompany, listCategories, listCustomFields } from "@/modules/catalog/queries";
import { recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { databaseRuleMessage } from "@/server/db-rules";
import type { Category, CustomField, ProductStatus } from "@/types/database";

// Import flow (all writes need the "catalog.import" permission):
//   1. startImport           — creates the `imports` record (status "validating").
//   2. recordImportErrors    — stores the errors found by the browser-side check, in batches.
//   3. importProductsChunk   — creates/updates products and their custom values, one batch per call.
//   4. finishImport          — sets the final status and counters.
// The file itself is parsed in the browser; every value that reaches these actions is untrusted
// and is validated and coerced again here.

/** Same limit as the page: one import holds at most this many rows. */
const MAX_IMPORT_ROWS = 5000;
/** Rows per importProductsChunk call. The page sends smaller batches when rows are large. */
const MAX_PRODUCTS_PER_CHUNK = 200;
/** Error records per recordImportErrors call. */
const MAX_ERRORS_PER_CALL = 1000;
const MAX_CUSTOM_VALUES_PER_ROW = 200;

const MAX_FILE_NAME_LENGTH = 255;
const MAX_NAME_LENGTH = 500;
const MAX_SKU_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 20_000;
const MAX_KEYWORDS_LENGTH = 5_000;
const MAX_CUSTOM_VALUE_LENGTH = 5_000;
const MAX_ERROR_FIELD_LENGTH = 100;
const MAX_ERROR_VALUE_LENGTH = 1_000;
const MAX_ERROR_MESSAGE_LENGTH = 500;

/** numeric(12, 2) and integer column bounds. */
const MAX_PRICE = 9_999_999_999.99;
const MAX_STOCK = 2_147_483_647;

const PRODUCT_STATUSES: readonly ProductStatus[] = ["active", "hidden", "out_of_stock", "draft"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ImportReferenceData = {
  categories: Category[];
  customFields: CustomField[];
};

export type ImportErrorItem = {
  row: number;
  field: string;
  value: string;
  error: string;
};

/** One file row as read in the browser: raw cell text, plus the chosen category and custom field ids. */
export type ImportProductRow = {
  rowNumber: number;
  name: string;
  sku: string;
  categoryId: string | null;
  price: string;
  stock: string;
  status: string;
  description: string;
  keywords: string;
  customValues: { fieldId: string; value: string }[];
};

export type ImportChunkResult = {
  created: number;
  updated: number;
  errors: ImportErrorItem[];
};

type PreparedRow = {
  rowNumber: number;
  name: string;
  sku: string;
  category: Category | null;
  price: number;
  stock: number;
  status: ProductStatus;
  description: string | null;
  keywords: string[];
  customValues: { field: CustomField; value: string }[];
};

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function cleanImportId(value: unknown) {
  const id = text(value);
  if (!UUID_PATTERN.test(id)) throw new ActionError("Импорт не найден.", 404);
  return id;
}

function splitKeywords(value: string) {
  return value
    .split(/[,;]+/)
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

function generateSkuDigits(length: number) {
  return String(randomInt(0, 10 ** length)).padStart(length, "0");
}

/** Locks an unfinished import of the company for the rest of the transaction. */
async function lockOpenImport(client: PoolClient, companyId: string, importId: string) {
  const result = await client.query<{ total_rows: number }>(
    "select total_rows from imports where id = $1 and company_id = $2 and status = 'validating' for update",
    [importId, companyId],
  );
  const row = result.rows[0];
  if (!row) throw new ActionError("Импорт не найден или уже завершён.", 404);
  return row;
}

async function insertImportErrors(client: PoolClient, companyId: string, importId: string, errors: ImportErrorItem[]) {
  if (errors.length === 0) return;
  await client.query(
    `insert into import_errors (company_id, import_id, row_number, field_name, raw_value, error_message)
     select $1, $2, e.row_number, e.field_name, e.raw_value, e.error_message
     from unnest($3::int[], $4::text[], $5::text[], $6::text[]) as e(row_number, field_name, raw_value, error_message)`,
    [
      companyId,
      importId,
      errors.map((error) => error.row),
      errors.map((error) => error.field),
      errors.map((error) => error.value),
      errors.map((error) => error.error),
    ],
  );
}

function cleanRowNumber(value: unknown, totalRows: number) {
  const rowNumber = Number(value);
  // Row 1 is the header, data rows are 2..totalRows + 1.
  if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber > totalRows + 1) {
    throw new ActionError("Некорректный номер строки импорта.");
  }
  return rowNumber;
}

function tooLong(row: number, field: string, value: string, max: number): ImportErrorItem {
  return {
    row,
    field,
    value: value.slice(0, MAX_ERROR_VALUE_LENGTH),
    error: `Значение слишком длинное (максимум ${max} символов).`,
  };
}

/** Validates and coerces one row the same way the page does; returns either the row or its errors. */
function prepareRow(
  raw: ImportProductRow,
  totalRows: number,
  categoriesById: Map<string, Category>,
  fieldsById: Map<string, CustomField>,
  requiredFields: CustomField[],
): { row: PreparedRow; errors: [] } | { row: null; errors: ImportErrorItem[] } {
  if (!raw || typeof raw !== "object") throw new ActionError("Некорректные данные импорта.");
  const rowNumber = cleanRowNumber(raw.rowNumber, totalRows);
  if (!Array.isArray(raw.customValues) || raw.customValues.length > MAX_CUSTOM_VALUES_PER_ROW) {
    throw new ActionError("Некорректные данные импорта.");
  }

  const errors: ImportErrorItem[] = [];
  const name = text(raw.name);
  const sku = text(raw.sku).toUpperCase();
  const priceText = text(raw.price);
  const stockText = text(raw.stock);
  const statusText = text(raw.status);
  const description = text(raw.description);
  const keywordsText = text(raw.keywords);
  const categoryId = text(raw.categoryId);

  if (!name) errors.push({ row: rowNumber, field: "name", value: "", error: "Название товара обязательно." });
  if (name.length > MAX_NAME_LENGTH) errors.push(tooLong(rowNumber, "name", name, MAX_NAME_LENGTH));
  if (sku.length > MAX_SKU_LENGTH) errors.push(tooLong(rowNumber, "sku", sku, MAX_SKU_LENGTH));
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    errors.push(tooLong(rowNumber, "description", description, MAX_DESCRIPTION_LENGTH));
  }
  if (keywordsText.length > MAX_KEYWORDS_LENGTH) {
    errors.push(tooLong(rowNumber, "keywords", keywordsText, MAX_KEYWORDS_LENGTH));
  }

  const price = Number(priceText) || 0;
  if (priceText && Number.isNaN(Number(priceText))) {
    errors.push({ row: rowNumber, field: "price", value: priceText.slice(0, MAX_ERROR_VALUE_LENGTH), error: "Цена должна быть числом." });
  } else if (!Number.isFinite(price) || price < 0 || price > MAX_PRICE) {
    errors.push({
      row: rowNumber,
      field: "price",
      value: priceText.slice(0, MAX_ERROR_VALUE_LENGTH),
      error: "Цена должна быть числом от 0 до 9 999 999 999.99.",
    });
  }

  const stock = Number(stockText) || 0;
  if (stockText && (!Number.isInteger(Number(stockText)) || stock < 0 || stock > MAX_STOCK)) {
    errors.push({
      row: rowNumber,
      field: "stock",
      value: stockText.slice(0, MAX_ERROR_VALUE_LENGTH),
      error: "Остаток должен быть целым числом >= 0.",
    });
  }

  let category: Category | null = null;
  if (categoryId) {
    category = (UUID_PATTERN.test(categoryId) && categoriesById.get(categoryId.toLowerCase())) || null;
    if (!category) errors.push({ row: rowNumber, field: "category", value: "", error: "Категория не найдена." });
  }

  const customValues = new Map<string, { field: CustomField; value: string }>();
  for (const item of raw.customValues) {
    const fieldId = text(item?.fieldId).toLowerCase();
    const value = text(item?.value);
    const field = UUID_PATTERN.test(fieldId) ? fieldsById.get(fieldId) : undefined;
    if (!field) {
      errors.push({ row: rowNumber, field: "custom_fields", value: "", error: "Пользовательское поле не найдено." });
      continue;
    }
    if (!value) continue;
    if (value.length > MAX_CUSTOM_VALUE_LENGTH) {
      errors.push(tooLong(rowNumber, field.key, value, MAX_CUSTOM_VALUE_LENGTH));
      continue;
    }
    customValues.set(field.id, { field, value });
  }

  for (const field of requiredFields) {
    if (!customValues.has(field.id)) {
      errors.push({
        row: rowNumber,
        field: field.key,
        value: "",
        error: "Обязательное пользовательское поле не заполнено.",
      });
    }
  }

  if (errors.length > 0) return { row: null, errors };

  const status = (PRODUCT_STATUSES as readonly string[]).includes(statusText) ? (statusText as ProductStatus) : "active";

  return {
    row: {
      rowNumber,
      name,
      sku,
      category,
      price,
      stock,
      status,
      description: description || null,
      keywords: splitKeywords(keywordsText),
      customValues: Array.from(customValues.values()),
    },
    errors: [],
  };
}

/** Returns the upper-cased SKUs from `candidates` that the company already uses. */
async function findTakenSkus(client: PoolClient, companyId: string, candidates: string[]) {
  if (candidates.length === 0) return new Map<string, string>();
  const result = await client.query<{ id: string; sku_key: string }>(
    `select id, upper(sku) as sku_key from products
     where company_id = $1 and upper(sku) = any($2::text[])
     order by created_at asc`,
    [companyId, candidates],
  );
  return new Map(result.rows.map((row) => [row.sku_key, row.id]));
}

/** Assigns a generated SKU ({prefix}-{category code}-{digits}) to every row without one. */
async function assignGeneratedSkus(
  client: PoolClient,
  companyId: string,
  rows: PreparedRow[],
  reserved: Set<string>,
  skuPrefix: string,
  skuDigits: number,
) {
  let pending = rows.filter((row) => !row.sku);

  for (let attempt = 0; attempt < 20 && pending.length > 0; attempt += 1) {
    const proposals = new Map<string, PreparedRow>();
    for (const row of pending) {
      const candidate = `${skuPrefix}-${row.category?.code ?? "000"}-${generateSkuDigits(skuDigits)}`.toUpperCase();
      if (!reserved.has(candidate) && !proposals.has(candidate)) proposals.set(candidate, row);
    }

    const taken = await findTakenSkus(client, companyId, Array.from(proposals.keys()));
    for (const [candidate, row] of proposals) {
      if (taken.has(candidate)) continue;
      row.sku = candidate;
      reserved.add(candidate);
    }
    pending = pending.filter((row) => !row.sku);
  }

  return pending;
}

const ROW_PG_MESSAGES: Record<string, string> = {
  "23505": "Товар с таким артикулом уже существует.",
  "23503": "Категория или пользовательское поле не найдены.",
  "23514": "Данные не прошли проверку.",
  "23502": "Не заполнено обязательное поле.",
  "22P02": "Некорректный формат данных.",
  "22003": "Число вне допустимого диапазона.",
};

function rowErrorMessage(error: unknown, stage: "product" | "custom_fields") {
  if (error instanceof ActionError) return error.message;
  const ruleMessage = databaseRuleMessage(error);
  if (ruleMessage) return ruleMessage;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && ROW_PG_MESSAGES[code]) return ROW_PG_MESSAGES[code];
  logAppError(stage === "product" ? "Import product save error" : "Import custom value save error", error);
  return stage === "product" ? "Не удалось сохранить товар." : "Не удалось сохранить пользовательские поля.";
}

async function saveRow(client: PoolClient, companyId: string, row: PreparedRow, existingId: string | undefined) {
  let stage: "product" | "custom_fields" = "product";
  await client.query("savepoint import_row");

  try {
    const values = [
      row.category?.id ?? null,
      row.name,
      row.sku,
      row.price,
      row.stock,
      row.status,
      row.description,
      row.keywords,
      row.status === "active" || row.status === "out_of_stock",
    ];
    const saved = existingId
      ? await client.query<{ id: string }>(
          `update products
           set category_id = $3, name = $4, sku = $5, price = $6, stock = $7, status = $8,
               description = $9, keywords = $10::text[], is_visible_in_api = $11
           where id = $1 and company_id = $2
           returning id`,
          [existingId, companyId, ...values],
        )
      : await client.query<{ id: string }>(
          `insert into products
             (company_id, category_id, name, sku, price, stock, status, description, keywords, is_visible_in_api)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10)
           returning id`,
          [companyId, ...values],
        );
    const productId = saved.rows[0]?.id;
    if (!productId) throw new ActionError("Товар не найден.");

    stage = "custom_fields";
    if (row.customValues.length > 0) {
      const typed = row.customValues.map(({ field, value }) => {
        const number = Number(value);
        return {
          fieldId: field.id,
          text: field.field_type === "text" || field.field_type === "select" ? value : null,
          number: field.field_type === "number" && Number.isFinite(number) ? number : null,
          boolean: field.field_type === "boolean" ? ["true", "1", "yes", "да"].includes(value.toLowerCase()) : null,
        };
      });
      await client.query(
        `insert into product_custom_values
           (company_id, product_id, custom_field_id, value_text, value_number, value_boolean, value_date)
         select $1, $2, v.field_id, v.value_text, v.value_number, v.value_boolean, null
         from unnest($3::uuid[], $4::text[], $5::numeric[], $6::boolean[])
           as v(field_id, value_text, value_number, value_boolean)
         on conflict (product_id, custom_field_id) do update
         set value_text = excluded.value_text,
             value_number = excluded.value_number,
             value_boolean = excluded.value_boolean,
             value_date = null
         where product_custom_values.company_id = excluded.company_id`,
        [
          companyId,
          productId,
          typed.map((item) => item.fieldId),
          typed.map((item) => item.text),
          typed.map((item) => item.number),
          typed.map((item) => item.boolean),
        ],
      );
    }

    await client.query("release savepoint import_row");
    return null;
  } catch (error) {
    await client.query("rollback to savepoint import_row");
    await client.query("release savepoint import_row");
    return { row: row.rowNumber, field: stage, value: row.sku, error: rowErrorMessage(error, stage) } satisfies ImportErrorItem;
  }
}

/** Categories and custom fields of the current company for the column/category mapping. */
export async function loadImportReferenceData(): Promise<ActionResult<ImportReferenceData>> {
  return runAction("Import reference data error", async () => {
    const { companyId } = await requireCompany();
    const [categories, customFields] = await Promise.all([listCategories(companyId), listCustomFields(companyId)]);
    return { categories, customFields };
  });
}

/** Creates the import record. Rows are written afterwards with importProductsChunk. */
export async function startImport(input: { fileName: string; totalRows: number }): Promise<ActionResult<{ importId: string }>> {
  return runAction("Import create error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    const fileName = text(input?.fileName).slice(0, MAX_FILE_NAME_LENGTH) || "import";
    const totalRows = Number(input?.totalRows);
    if (!Number.isInteger(totalRows) || totalRows < 1) {
      throw new ActionError("Файл пустой или не содержит строк для импорта.");
    }
    if (totalRows > MAX_IMPORT_ROWS) {
      throw new ActionError(`Слишком много строк. Максимум для одного импорта: ${MAX_IMPORT_ROWS}.`);
    }

    const result = await getPool().query<{ id: string }>(
      `insert into imports (company_id, file_name, status, total_rows, success_rows, error_rows)
       values ($1, $2, 'validating', $3, 0, 0)
       returning id`,
      [companyId, fileName, totalRows],
    );
    return { importId: result.rows[0].id };
  });
}

/** Stores errors found by the page's pre-import check. At most MAX_ERRORS_PER_CALL (1000) per call. */
export async function recordImportErrors(importId: string, errors: ImportErrorItem[]): Promise<ActionResult<null>> {
  return runAction("Import errors save error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    const id = cleanImportId(importId);
    if (!Array.isArray(errors)) throw new ActionError("Некорректные данные импорта.");
    if (errors.length > MAX_ERRORS_PER_CALL) {
      throw new ActionError(`За один запрос можно сохранить не больше ${MAX_ERRORS_PER_CALL} ошибок.`);
    }
    if (errors.length === 0) return null;

    await withTransaction(async (client) => {
      const { total_rows: totalRows } = await lockOpenImport(client, companyId, id);
      const cleaned = errors.map((error) => {
        if (!error || typeof error !== "object") throw new ActionError("Некорректные данные импорта.");
        const field = text(error.field).slice(0, MAX_ERROR_FIELD_LENGTH);
        const message = text(error.error).slice(0, MAX_ERROR_MESSAGE_LENGTH);
        if (!field || !message) throw new ActionError("Некорректные данные импорта.");
        return {
          row: cleanRowNumber(error.row, totalRows),
          field,
          value: text(error.value).slice(0, MAX_ERROR_VALUE_LENGTH),
          error: message,
        };
      });
      await insertImportErrors(client, companyId, id, cleaned);
    });
    return null;
  });
}

/**
 * Creates or updates the products of one batch (at most MAX_PRODUCTS_PER_CHUNK = 200 rows) in one transaction.
 * A product is matched by SKU (case-insensitive); rows without SKU get a generated one. The page sends
 * rows that have an SKU before rows that do not, so generated SKUs are checked against every file SKU.
 * Each row is saved under its own savepoint, so a failing row is reported and skipped while the
 * rest of the batch is kept. Row errors are stored in import_errors and returned to the page.
 */
export async function importProductsChunk(
  importId: string,
  rows: ImportProductRow[],
): Promise<ActionResult<ImportChunkResult>> {
  return runAction("Import chunk error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    const id = cleanImportId(importId);
    if (!Array.isArray(rows)) throw new ActionError("Некорректные данные импорта.");
    if (rows.length > MAX_PRODUCTS_PER_CHUNK) {
      throw new ActionError(`За один запрос можно импортировать не больше ${MAX_PRODUCTS_PER_CHUNK} строк.`);
    }
    if (rows.length === 0) return { created: 0, updated: 0, errors: [] };

    const [company, categories, customFields] = await Promise.all([
      getCompany(companyId),
      listCategories(companyId),
      listCustomFields(companyId),
    ]);
    const categoriesById = new Map(categories.map((category) => [category.id.toLowerCase(), category]));
    const fieldsById = new Map(customFields.map((field) => [field.id.toLowerCase(), field]));
    const requiredFields = customFields.filter((field) => field.is_required);

    return withTransaction(async (client) => {
      const { total_rows: totalRows } = await lockOpenImport(client, companyId, id);
      const errors: ImportErrorItem[] = [];
      const prepared: PreparedRow[] = [];
      const seenSkus = new Set<string>();

      for (const raw of rows) {
        const result = prepareRow(raw, totalRows, categoriesById, fieldsById, requiredFields);
        if (!result.row) {
          errors.push(...result.errors);
          continue;
        }
        if (result.row.sku) {
          if (seenSkus.has(result.row.sku)) {
            errors.push({ row: result.row.rowNumber, field: "sku", value: result.row.sku, error: "SKU повторяется в файле." });
            continue;
          }
          seenSkus.add(result.row.sku);
        }
        prepared.push(result.row);
      }

      const existingBySku = await findTakenSkus(client, companyId, Array.from(seenSkus));
      const notGenerated = await assignGeneratedSkus(
        client,
        companyId,
        prepared,
        new Set(seenSkus),
        company.sku_prefix,
        company.sku_random_digits,
      );
      for (const row of notGenerated) {
        errors.push({
          row: row.rowNumber,
          field: "sku",
          value: "",
          error: "Не удалось сгенерировать уникальный артикул, попробуйте ещё раз",
        });
      }

      let created = 0;
      let updated = 0;
      for (const row of prepared) {
        if (!row.sku) continue;
        const existingId = existingBySku.get(row.sku);
        const rowError = await saveRow(client, companyId, row, existingId);
        if (rowError) {
          errors.push(rowError);
        } else if (existingId) {
          updated += 1;
        } else {
          created += 1;
        }
      }

      errors.sort((first, second) => first.row - second.row);
      await insertImportErrors(client, companyId, id, errors);
      await client.query(
        `update imports
         set created_products = created_products + $3, updated_products = updated_products + $4
         where id = $1 and company_id = $2`,
        [id, companyId, created, updated],
      );

      return { created, updated, errors };
    });
  });
}

/**
 * Sets the final status and counters of an import from what was stored.
 * `aborted` marks an import that stopped half-way as failed.
 */
export async function finishImport(importId: string, aborted: boolean): Promise<ActionResult<null>> {
  return runAction("Import finish error", async () => {
    const context = await requirePermission("catalog.import");
    const { companyId } = context;
    const id = cleanImportId(importId);
    await withTransaction(async (client) => {
      const result = await client.query<{
        file_name: string;
        status: string;
        total_rows: number;
        created_products: number;
        updated_products: number;
        error_rows: number;
      }>(
        `update imports i
         set error_rows = s.error_count,
             success_rows = i.created_products + i.updated_products,
             status = case when $3::boolean or s.error_count > 0 then 'failed' else 'completed' end
         from (
           select count(*)::int as error_count
           from import_errors
           where import_id = $1 and company_id = $2
         ) s
         where i.id = $1 and i.company_id = $2 and i.status = 'validating'
         returning i.file_name, i.status, i.total_rows, i.created_products, i.updated_products, i.error_rows`,
        [id, companyId, aborted === true],
      );
      if (result.rowCount !== 1) throw new ActionError("Импорт не найден или уже завершён.", 404);
      const done = result.rows[0];
      await recordAudit(
        context,
        {
          action: "import.finish",
          entityType: "import",
          entityId: id,
          summary:
            `Импорт «${done.file_name}»${aborted === true ? " прерван" : ""}: ` +
            `создано ${done.created_products}, обновлено ${done.updated_products}, ошибок ${done.error_rows}`,
          details: {
            status: done.status,
            total_rows: done.total_rows,
            created: done.created_products,
            updated: done.updated_products,
            errors: done.error_rows,
          },
        },
        client,
      );
    });
    return null;
  });
}
