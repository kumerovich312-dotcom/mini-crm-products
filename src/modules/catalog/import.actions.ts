"use server";

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { logAppError } from "@/lib/errors";
import { fieldAppliesToCategory } from "@/modules/catalog/category-tree";
import {
  IMPORT_ERRORS_PER_REQUEST,
  IMPORT_ROWS_PER_REQUEST,
  IMPORT_SKUS_PER_REQUEST,
  IMPORT_COLUMN_LABELS,
  IMPORT_MODES,
  MAX_IMPORT_ROWS,
  importCellProblem,
  importFieldProblem,
  isImportColumn,
  parseImportMoney,
  parseImportNumber,
  parseImportQuantity,
  parseImportStatus,
  parseImportYesNo,
  splitKeywords,
  type ImportColumn,
  type ImportMode,
} from "@/modules/catalog/import-columns";
import { listCategories, listCustomFields } from "@/modules/catalog/queries";
import { cleanBarcode } from "@/modules/catalog/variant-helpers";
import { addMissingOptionValues } from "@/modules/catalog/variants";
import { applyImportedStock, type ImportedStock } from "@/modules/stock/catalog-stock";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import { databaseRuleMessage } from "@/server/db-rules";
import { has } from "@/server/permissions";
import type { Category, CustomField, ProductKind, ProductStatus } from "@/types/database";

// Import flow (all writes need the "catalog.import" permission):
//   1. startImport           — creates the `imports` record (status "validating"), with the mode and columns.
//   2. recordImportErrors    — stores the errors found by the browser-side check, in batches.
//   3. importProductsChunk   — creates/updates products and their characteristics, one batch per call.
//   4. finishImport          — sets the final status and counters, writes the action log.
// The file is parsed in the browser; every value that reaches these actions is untrusted and is
// checked again here with the same rules (import-columns.ts).
//
// What a row changes: only the file's columns, and only cells that are not empty. A file with
// "Артикул" and "Цена" changes prices and nothing else; an empty cell keeps the product's value.

const MAX_FILE_NAME_LENGTH = 255;
const MAX_CELL_LENGTH = 20_000;
const MAX_CUSTOM_VALUES_PER_ROW = 300;
const MAX_COLUMN_TITLE_LENGTH = 100;
const MAX_ERROR_FIELD_LENGTH = 100;
const MAX_ERROR_VALUE_LENGTH = 1_000;
const MAX_ERROR_MESSAGE_LENGTH = 500;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set<string>(IMPORT_MODES.map((mode) => mode.value));
const SELLABLE: readonly ProductStatus[] = ["active", "out_of_stock"];

export type ImportReferenceData = {
  categories: Category[];
  customFields: CustomField[];
  /** May create the file's missing categories (owner, administrator). */
  canCreateCategories: boolean;
};

export type ImportErrorItem = {
  row: number;
  /** Column title, e.g. "Цена" or a characteristic name. */
  field: string;
  value: string;
  error: string;
};

/** One file row as read in the browser. */
export type ImportProductRow = {
  rowNumber: number;
  /** Cell text of the file's product columns; an empty or missing cell keeps the product's value. */
  values: Partial<Record<ImportColumn, string>>;
  /** The category of the row's "Категория" cell (matched or created on the page); null: none given. */
  categoryId: string | null;
  /** Characteristics, non-empty cells only. */
  customValues: { fieldId: string; value: string }[];
};

export type ImportChunkInput = {
  mode: ImportMode;
  /** Category for new products whose row gives none; null: without a category. */
  defaultCategoryId: string | null;
  rows: ImportProductRow[];
};

export type ImportChunkResult = {
  created: number;
  updated: number;
  /** Rows left out by the mode: unknown SKUs when only updating, known ones when only creating. */
  skipped: number;
  errors: ImportErrorItem[];
};

/** SKUs of a file as the catalog has them now. */
export type ImportSkuLookup = {
  /** Upper-cased SKUs of existing products. */
  existing: string[];
  /** SKUs that belong to a variant (size, colour) of a product: the import doesn't change variants. */
  variants: Array<{ sku: string; productName: string }>;
};

type ExistingProduct = {
  id: string;
  sku_key: string;
  status: ProductStatus;
  is_visible_in_api: boolean;
  category_id: string | null;
  /** numeric comes as text from pg. */
  stock: string;
  has_variants: boolean;
  kind: ProductKind;
};

/** What one row writes: product columns, the computed ones and the characteristics. */
type RowPlan = {
  rowNumber: number;
  sku: string;
  name: string | null;
  /** products column → value, for cells given in the file. */
  columns: Map<string, unknown>;
  status: ProductStatus | null;
  showInApi: boolean | null;
  stock: number | null;
  barcode: string | null;
  categoryId: string | null;
  customValues: Array<{ field: CustomField; value: string }>;
};

/** File column → products column for the plain ones. */
const PLAIN_COLUMNS: Partial<Record<ImportColumn, string>> = {
  name: "name",
  price: "price",
  compareAtPrice: "compare_at_price",
  shortDescription: "short_description",
  description: "description",
  keywords: "keywords",
  slug: "slug",
  seoTitle: "seo_title",
  seoDescription: "seo_description",
  showOnSite: "show_on_site",
};

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function cleanImportId(value: unknown) {
  const id = text(value);
  if (!UUID_PATTERN.test(id)) throw new ActionError("Импорт не найден.", 404);
  return id;
}

function badData(): never {
  throw new ActionError("Некорректные данные импорта. Обновите страницу и загрузите файл снова.");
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
      errors.map((error) => error.field.slice(0, MAX_ERROR_FIELD_LENGTH)),
      errors.map((error) => error.value.slice(0, MAX_ERROR_VALUE_LENGTH)),
      errors.map((error) => error.error.slice(0, MAX_ERROR_MESSAGE_LENGTH)),
    ],
  );
}

function cleanRowNumber(value: unknown, totalRows: number) {
  const rowNumber = Number(value);
  // Row 1 is the header, data rows are 2..totalRows + 1.
  if (!Number.isInteger(rowNumber) || rowNumber < 2 || rowNumber > totalRows + 1) badData();
  return rowNumber;
}

function rowError(row: number, field: string, value: string, error: string): ImportErrorItem {
  return { row, field, value: value.slice(0, MAX_ERROR_VALUE_LENGTH), error };
}

/** Checks one row with the page's rules; returns what it writes or its errors. */
function planRow(
  raw: ImportProductRow,
  totalRows: number,
  categoriesById: Map<string, Category>,
  fieldsById: Map<string, CustomField>,
): { plan: RowPlan; errors: null } | { plan: null; errors: ImportErrorItem[] } {
  if (!raw || typeof raw !== "object") badData();
  const rowNumber = cleanRowNumber(raw.rowNumber, totalRows);
  const rawValues = raw.values;
  if (!rawValues || typeof rawValues !== "object" || Array.isArray(rawValues)) badData();
  if (!Array.isArray(raw.customValues) || raw.customValues.length > MAX_CUSTOM_VALUES_PER_ROW) badData();

  const errors: ImportErrorItem[] = [];
  const cells = new Map<ImportColumn, string>();
  for (const [key, value] of Object.entries(rawValues)) {
    if (!isImportColumn(key) || typeof value !== "string" || value.length > MAX_CELL_LENGTH) badData();
    const cell = value.trim();
    if (!cell || key === "category") continue;
    const problem = importCellProblem(key, cell);
    if (problem) errors.push(rowError(rowNumber, IMPORT_COLUMN_LABELS[key], cell, problem));
    else cells.set(key, cell);
  }

  const plan: RowPlan = {
    rowNumber,
    sku: (cells.get("sku") ?? "").toUpperCase(),
    name: cells.get("name") ?? null,
    columns: new Map(),
    status: null,
    showInApi: null,
    stock: null,
    barcode: null,
    categoryId: null,
    customValues: [],
  };

  for (const [key, cell] of cells) {
    const column = PLAIN_COLUMNS[key];
    switch (key) {
      case "price":
        plan.columns.set("price", parseImportMoney(cell));
        break;
      case "compareAtPrice": {
        // 0 removes the old price: there is no way to "clear" a cell, an empty one keeps the value.
        const price = parseImportMoney(cell);
        plan.columns.set("compare_at_price", price ? price : null);
        break;
      }
      case "keywords":
        plan.columns.set("keywords", splitKeywords(cell));
        break;
      case "slug":
        plan.columns.set("slug", cell.toLowerCase());
        break;
      case "showOnSite":
        plan.columns.set("show_on_site", parseImportYesNo(cell));
        break;
      case "status":
        plan.status = parseImportStatus(cell);
        break;
      case "showInApi":
        plan.showInApi = parseImportYesNo(cell);
        break;
      case "stock":
        plan.stock = parseImportQuantity(cell);
        break;
      case "barcode":
        plan.barcode = cleanBarcode(cell);
        break;
      case "sku":
        break;
      default:
        if (column) plan.columns.set(column, cell);
    }
  }

  const categoryId = text(raw.categoryId);
  if (categoryId) {
    const category = UUID_PATTERN.test(categoryId) ? categoriesById.get(categoryId.toLowerCase()) : undefined;
    if (!category) errors.push(rowError(rowNumber, "Категория", "", "Категория не найдена. Обновите страницу."));
    else plan.categoryId = category.id;
  }

  const seen = new Set<string>();
  for (const item of raw.customValues) {
    const fieldId = text(item?.fieldId).toLowerCase();
    const value = typeof item?.value === "string" ? item.value.trim() : "";
    const field = UUID_PATTERN.test(fieldId) ? fieldsById.get(fieldId) : undefined;
    if (!field || seen.has(field.id) || (typeof item?.value === "string" && item.value.length > MAX_CELL_LENGTH)) badData();
    seen.add(field.id);
    if (!value) continue;
    const problem = importFieldProblem(field, value);
    if (problem) errors.push(rowError(rowNumber, field.name, value, problem));
    else plan.customValues.push({ field, value });
  }

  return errors.length > 0 ? { plan: null, errors } : { plan, errors: null };
}

function fieldOptions(field: CustomField) {
  return Array.isArray(field.options) ? field.options.filter((option): option is string => typeof option === "string") : [];
}

/** Products and variants of the company with these upper-cased SKUs. */
async function findSkus(db: Pool | PoolClient, companyId: string, keys: string[], lock: boolean) {
  if (keys.length === 0) return { products: new Map<string, ExistingProduct>(), variants: new Map<string, string>() };
  const [products, variants] = await Promise.all([
    db.query<ExistingProduct>(
      `select p.id, upper(p.sku) as sku_key, p.status, p.is_visible_in_api, p.category_id, p.stock, p.kind,
              exists (
                select 1 from product_variants v
                where v.product_id = p.id and v.company_id = p.company_id and v.options <> '{}'::jsonb
              ) as has_variants
       from products p
       where p.company_id = $1 and upper(p.sku) = any($2::text[])
       order by p.created_at
       ${lock ? "for update of p" : ""}`,
      [companyId, keys],
    ),
    db.query<{ sku_key: string; name: string }>(
      `select upper(v.sku) as sku_key, p.name
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and upper(v.sku) = any($2::text[]) and v.options <> '{}'::jsonb`,
      [companyId, keys],
    ),
  ]);
  const byKey = new Map<string, ExistingProduct>();
  for (const row of products.rows) if (!byKey.has(row.sku_key)) byKey.set(row.sku_key, row);
  return { products: byKey, variants: new Map(variants.rows.map((row) => [row.sku_key, row.name])) };
}

const ROW_PG_MESSAGES: Record<string, string> = {
  "23505": "Такой артикул или штрих-код уже есть у другого товара.",
  "23503": "Категория или характеристика не найдены. Обновите страницу.",
  "23514": "Данные не прошли проверку.",
  "23502": "Не заполнено обязательное поле.",
  "22P02": "Некорректный формат данных.",
  "22003": "Число слишком большое.",
};

const CONSTRAINT_FIELDS: Record<string, string> = {
  products_company_slug_key: "Адрес страницы",
  products_slug_format: "Адрес страницы",
  product_variants_company_barcode_key: "Штрих-код",
  product_variants_barcode_format: "Штрих-код",
  products_company_id_sku_key: "Артикул",
  product_variants_company_sku_key: "Артикул",
};

function describeRowFailure(error: unknown, stage: string): { field: string; message: string } {
  if (error instanceof ActionError) return { field: stage, message: error.message };
  const { code, constraint, message } = (error ?? {}) as { code?: unknown; constraint?: unknown; message?: unknown };
  const field =
    (typeof constraint === "string" && CONSTRAINT_FIELDS[constraint]) ||
    (message === "sku_taken" ? "Артикул" : message === "product_has_variants" ? "Остаток" : stage);
  const ruleMessage = databaseRuleMessage(error);
  if (ruleMessage) return { field, message: ruleMessage };
  if (typeof code === "string" && ROW_PG_MESSAGES[code]) return { field, message: ROW_PG_MESSAGES[code] };
  logAppError("Import row save error", error);
  return { field, message: "Не удалось сохранить строку." };
}

/** products columns and values of one row, with status and "Для бота" worked out against the product. */
function productAssignments(plan: RowPlan, existing: ExistingProduct | null, defaultCategoryId: string | null) {
  const assignments = new Map(plan.columns);
  const status = plan.status ?? existing?.status ?? "active";
  // "Для бота" only for products on sale. A product put on sale by the file is shown to the bot
  // unless the file says otherwise; otherwise the current switch stays.
  const becameSellable = Boolean(existing && plan.status && !SELLABLE.includes(existing.status));
  const wantsApi = plan.showInApi ?? (existing && !becameSellable ? existing.is_visible_in_api : true);
  const isVisibleInApi = SELLABLE.includes(status) && wantsApi;

  if (plan.status) assignments.set("status", plan.status);
  if (!existing) assignments.set("status", status);
  if (!existing || existing.is_visible_in_api !== isVisibleInApi) assignments.set("is_visible_in_api", isVisibleInApi);

  const categoryId = plan.categoryId ?? (existing ? null : defaultCategoryId);
  if (categoryId) assignments.set("category_id", categoryId);
  // «Остаток» is not a product column any more: it goes to the warehouse by a document (applyImportedStock).
  return assignments;
}

async function saveRow(
  client: PoolClient,
  companyId: string,
  plan: RowPlan,
  existing: ExistingProduct | null,
  defaultCategoryId: string | null,
): Promise<{ productId: string; error: null } | { productId: null; error: ImportErrorItem }> {
  let stage = "Товар";
  await client.query("savepoint import_row");
  try {
    const assignments = productAssignments(plan, existing, defaultCategoryId);
    let productId: string;

    if (existing) {
      productId = existing.id;
      if (assignments.size > 0) {
        const params: unknown[] = [existing.id, companyId];
        // Column names come from PLAIN_COLUMNS and productAssignments, never from the file.
        const columns = [...assignments.keys()];
        const values = [...assignments.values()].map((value, index) => {
          params.push(value);
          return `$${params.length}${columns[index] === "keywords" ? "::text[]" : ""}`;
        });
        // The same file loaded again changes nothing: a product with the same values is not
        // rewritten and keeps its "changed" date.
        await client.query(
          `update products set ${columns.map((column, index) => `${column} = ${values[index]}`).join(", ")}
           where id = $1 and company_id = $2 and row(${columns.join(", ")}) is distinct from row(${values.join(", ")})`,
          params,
        );
      }
    } else {
      const columns = ["company_id", "sku", ...assignments.keys()];
      // Empty SKU: the database gives the company's next one (catalog_next_sku()).
      const params: unknown[] = [companyId, plan.sku || null, ...assignments.values()];
      const placeholders = columns.map((column, index) => `$${index + 1}${column === "keywords" ? "::text[]" : ""}`);
      const inserted = await client.query<{ id: string }>(
        `insert into products (${columns.join(", ")}) values (${placeholders.join(", ")}) returning id`,
        params,
      );
      productId = inserted.rows[0].id;
    }

    if (plan.barcode !== null) {
      stage = "Штрих-код";
      await client.query(
        `update product_variants set barcode = $3
         where product_id = $1 and company_id = $2 and options = '{}'::jsonb and barcode is distinct from $3`,
        [productId, companyId, plan.barcode],
      );
    }

    if (plan.customValues.length > 0) {
      stage = "Характеристики";
      const typed = plan.customValues.map(({ field, value }) => ({
        fieldId: field.id,
        text: field.field_type === "text" || field.field_type === "select" ? value : null,
        number: field.field_type === "number" ? parseImportNumber(value) : null,
        boolean: field.field_type === "boolean" ? parseImportYesNo(value) : null,
      }));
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
         where product_custom_values.company_id = excluded.company_id
           and row(product_custom_values.value_text, product_custom_values.value_number,
                   product_custom_values.value_boolean, product_custom_values.value_date)
               is distinct from row(excluded.value_text, excluded.value_number, excluded.value_boolean, excluded.value_date)`,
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
    return { productId, error: null };
  } catch (error) {
    await client.query("rollback to savepoint import_row");
    await client.query("release savepoint import_row");
    const { field, message } = describeRowFailure(error, stage);
    return { productId: null, error: rowError(plan.rowNumber, field, plan.sku, message) };
  }
}

/** Checks a planned row against its product: things only the catalog can tell. */
function rowProblems(
  plan: RowPlan,
  existing: ExistingProduct | null,
  defaultCategoryId: string | null,
  categories: Category[],
  requiredFields: CustomField[],
): ImportErrorItem[] {
  const errors: ImportErrorItem[] = [];
  const row = plan.rowNumber;
  // A product with variants: the export gives its total stock; the same number back changes nothing.
  if (existing?.has_variants && plan.stock !== null && Number(existing.stock) === plan.stock) plan.stock = null;
  if (existing?.has_variants && plan.stock !== null) {
    errors.push(
      rowError(row, "Остаток", String(plan.stock), "У товара есть варианты: остаток меняется у каждого в карточке товара."),
    );
  }
  if (existing?.has_variants && plan.barcode !== null) {
    errors.push(rowError(row, "Штрих-код", plan.barcode, "У товара есть варианты: штрих-коды у каждого варианта в карточке товара."));
  }
  // A service keeps the code the database gave it; its card has no barcode to set.
  // (Its «Остаток» is left out with a note by applyImportedStock, the rest of the row is saved.)
  if (existing?.kind === "service" && plan.barcode !== null) {
    errors.push(rowError(row, "Штрих-код", plan.barcode, "Это услуга: штрих-кода у услуг нет. Оставьте ячейку пустой."));
  }
  if (!existing && !plan.name) errors.push(rowError(row, "Название", "", "Для нового товара нужно название."));

  const categoryId = plan.categoryId ?? (existing ? existing.category_id : defaultCategoryId);
  const category = categories.find((item) => item.id === categoryId);
  for (const { field, value } of plan.customValues) {
    if (!fieldAppliesToCategory(field, categoryId, categories)) {
      errors.push(
        rowError(row, field.name, value, `Характеристика «${field.name}» не относится к ${category ? `категории «${category.name}»` : "товарам без категории"}.`),
      );
    }
  }
  if (!existing) {
    const given = new Set(plan.customValues.map((item) => item.field.id));
    for (const field of requiredFields) {
      if (!given.has(field.id) && fieldAppliesToCategory(field, categoryId, categories)) {
        errors.push(rowError(row, field.name, "", `Для нового товара нужна характеристика «${field.name}».`));
      }
    }
  }
  return errors;
}

/** Categories and characteristics of the current company for the column and category matching. */
export async function loadImportReferenceData(): Promise<ActionResult<ImportReferenceData>> {
  return runAction("Import reference data error", async () => {
    const context = await requirePermission("catalog.import");
    const { companyId } = context;
    const [categories, customFields] = await Promise.all([listCategories(companyId), listCustomFields(companyId)]);
    return { categories, customFields, canCreateCategories: has(context, "catalog.structure") };
  });
}

/** Which SKUs of the file the catalog already has: the check step shows how many products are new. */
export async function lookupImportSkus(skus: string[]): Promise<ActionResult<ImportSkuLookup>> {
  return runAction("Import SKU lookup error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    if (!Array.isArray(skus) || skus.length > IMPORT_SKUS_PER_REQUEST) badData();
    const keys = [...new Set(skus.map((sku) => text(sku).toUpperCase()).filter((sku) => sku && sku.length <= 100))];
    const found = await findSkus(getPool(), companyId, keys, false);
    return {
      existing: [...found.products.keys()],
      variants: [...found.variants]
        .filter(([key]) => !found.products.has(key))
        .map(([sku, productName]) => ({ sku, productName })),
    };
  });
}

/** Creates the import record. Rows are written afterwards with importProductsChunk. */
export async function startImport(input: {
  fileName: string;
  totalRows: number;
  mode: ImportMode;
  /** Titles of the file's columns that are written, for the action log. */
  columns: string[];
}): Promise<ActionResult<{ importId: string }>> {
  return runAction("Import create error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    const fileName = text(input?.fileName).slice(0, MAX_FILE_NAME_LENGTH) || "import";
    const totalRows = Number(input?.totalRows);
    if (!Number.isInteger(totalRows) || totalRows < 1) {
      throw new ActionError("Файл пустой или не содержит строк для импорта.");
    }
    if (totalRows > MAX_IMPORT_ROWS) {
      throw new ActionError(`Слишком много строк. За один раз — не больше ${MAX_IMPORT_ROWS.toLocaleString("ru-RU")}.`);
    }
    if (!MODES.has(input?.mode)) badData();
    if (!Array.isArray(input.columns) || input.columns.length > 300) badData();
    const columns = input.columns.map((column) => text(column).slice(0, MAX_COLUMN_TITLE_LENGTH)).filter(Boolean);

    const result = await getPool().query<{ id: string }>(
      `insert into imports (company_id, file_name, status, total_rows, success_rows, error_rows, mode, columns)
       values ($1, $2, 'validating', $3, 0, 0, $4, $5::text[])
       returning id`,
      [companyId, fileName, totalRows, input.mode, columns],
    );
    return { importId: result.rows[0].id };
  });
}

/** Stores errors found by the page's check. At most IMPORT_ERRORS_PER_REQUEST per call. */
export async function recordImportErrors(importId: string, errors: ImportErrorItem[]): Promise<ActionResult<null>> {
  return runAction("Import errors save error", async () => {
    const { companyId } = await requirePermission("catalog.import");
    const id = cleanImportId(importId);
    if (!Array.isArray(errors) || errors.length > IMPORT_ERRORS_PER_REQUEST) badData();
    if (errors.length === 0) return null;

    await withTransaction(async (client) => {
      const { total_rows: totalRows } = await lockOpenImport(client, companyId, id);
      const cleaned = errors.map((error) => {
        if (!error || typeof error !== "object") badData();
        const field = text(error.field);
        const message = text(error.error);
        if (!field || !message) badData();
        return rowError(cleanRowNumber(error.row, totalRows), field, text(error.value), message);
      });
      await insertImportErrors(client, companyId, id, cleaned);
    });
    return null;
  });
}

/** New values of list characteristics ("Цвет": «мятный») found in the rows. */
function newOptionValues(plans: RowPlan[]) {
  const missing = new Map<string, { field: CustomField; values: Set<string> }>();
  for (const plan of plans) {
    for (const { field, value } of plan.customValues) {
      if (field.field_type !== "select" || fieldOptions(field).includes(value)) continue;
      const entry = missing.get(field.id) ?? { field, values: new Set<string>() };
      entry.values.add(value);
      missing.set(field.id, entry);
    }
  }
  return [...missing.values()].map(({ field, values }) => ({ field, values: [...values] }));
}

/**
 * Writes one batch (at most IMPORT_ROWS_PER_REQUEST rows) in one transaction.
 * A product is matched by SKU, case-insensitively; rows without SKU are new products and get the
 * company's next SKU. The page sends rows with an SKU first, so the counter skips every file SKU.
 * Each row is saved under its own savepoint: a failing row is reported and skipped, the rest is kept.
 */
export async function importProductsChunk(importId: string, input: ImportChunkInput): Promise<ActionResult<ImportChunkResult>> {
  return runAction("Import chunk error", async () => {
    const context: CompanyContext = await requirePermission("catalog.import");
    const { companyId } = context;
    const id = cleanImportId(importId);
    if (!input || typeof input !== "object" || !MODES.has(input.mode) || !Array.isArray(input.rows)) badData();
    if (input.rows.length > IMPORT_ROWS_PER_REQUEST) badData();
    if (input.rows.length === 0) return { created: 0, updated: 0, skipped: 0, errors: [] };

    const [categories, customFields] = await Promise.all([listCategories(companyId), listCustomFields(companyId)]);
    const categoriesById = new Map(categories.map((category) => [category.id.toLowerCase(), category]));
    const fieldsById = new Map(customFields.map((field) => [field.id.toLowerCase(), field]));
    const requiredFields = customFields.filter((field) => field.is_required);
    const defaultId = text(input.defaultCategoryId).toLowerCase();
    const defaultCategoryId = defaultId ? (categoriesById.get(defaultId)?.id ?? null) : null;
    if (defaultId && !defaultCategoryId) throw new ActionError("Категория для новых товаров не найдена. Обновите страницу.");

    return withTransaction(async (client) => {
      const { total_rows: totalRows } = await lockOpenImport(client, companyId, id);
      // Search is indexed once for the whole batch, below, instead of after every statement of every row.
      await client.query("set local catalog.defer_search_index = 'on'");
      const errors: ImportErrorItem[] = [];
      const plans: RowPlan[] = [];
      const seenSkus = new Set<string>();

      for (const raw of input.rows) {
        const result = planRow(raw, totalRows, categoriesById, fieldsById);
        if (!result.plan) {
          errors.push(...result.errors);
          continue;
        }
        if (result.plan.sku) {
          if (seenSkus.has(result.plan.sku)) {
            errors.push(rowError(result.plan.rowNumber, "Артикул", result.plan.sku, "Артикул повторяется в файле."));
            continue;
          }
          seenSkus.add(result.plan.sku);
        }
        plans.push(result.plan);
      }

      const found = await findSkus(client, companyId, [...seenSkus], true);
      let created = 0;
      let updated = 0;
      let skipped = 0;
      const toSave: Array<{ plan: RowPlan; existing: ExistingProduct | null }> = [];

      for (const plan of plans) {
        const existing = (plan.sku && found.products.get(plan.sku)) || null;
        const variantOf = plan.sku && !existing ? found.variants.get(plan.sku) : undefined;
        if (variantOf) {
          errors.push(
            rowError(plan.rowNumber, "Артикул", plan.sku, `Это артикул варианта товара «${variantOf}». Варианты меняются в карточке товара.`),
          );
          continue;
        }
        if (input.mode === "update" && !existing) {
          if (!plan.sku) errors.push(rowError(plan.rowNumber, "Артикул", "", "Нет артикула: непонятно, какой товар обновить."));
          else skipped += 1;
          continue;
        }
        if (input.mode === "create" && existing) {
          skipped += 1;
          continue;
        }
        const problems = rowProblems(plan, existing, defaultCategoryId, categories, requiredFields);
        if (problems.length > 0) errors.push(...problems);
        else toSave.push({ plan, existing });
      }

      // New values of list characteristics go into their lists, like typing a new colour in the card.
      const missing = newOptionValues(toSave.map((item) => item.plan));
      if (missing.length > 0) {
        if (!has(context, "catalog.structure")) {
          const { field, values } = missing[0];
          throw new ActionError(
            `Значений ${values.slice(0, 5).map((value) => `«${value}»`).join(", ")} нет в списке «${field.name}». ` +
              "Новые значения добавляет владелец или администратор.",
          );
        }
        await addMissingOptionValues(client, context, missing);
      }

      const savedIds: string[] = [];
      const stockTargets: ImportedStock[] = [];
      for (const { plan, existing } of toSave) {
        const saved = await saveRow(client, companyId, plan, existing, defaultCategoryId);
        if (saved.error) {
          errors.push(saved.error);
          continue;
        }
        savedIds.push(saved.productId);
        if (plan.stock !== null) stockTargets.push({ productId: saved.productId, total: plan.stock, row: plan.rowNumber });
        if (existing) updated += 1;
        else created += 1;
      }
      if (stockTargets.length > 0) {
        const file = await client.query<{ file_name: string }>("select file_name from imports where id = $1 and company_id = $2", [
          id,
          companyId,
        ]);
        const stock = await applyImportedStock(client, context, stockTargets, file.rows[0]?.file_name ?? "import");
        for (const problem of stock.problems) {
          errors.push(rowError(problem.row, "Остаток", String(problem.total), problem.message));
        }
      }
      await client.query("set local catalog.defer_search_index = 'off'");
      await client.query("select catalog_index_products_now($1::uuid[])", [savedIds]);

      errors.sort((first, second) => first.row - second.row);
      await insertImportErrors(client, companyId, id, errors);
      await client.query(
        `update imports
         set created_products = created_products + $3, updated_products = updated_products + $4,
             skipped_rows = skipped_rows + $5
         where id = $1 and company_id = $2`,
        [id, companyId, created, updated, skipped],
      );

      return { created, updated, skipped, errors };
    });
  });
}

/**
 * Sets the final status and counters of an import from what was stored, and writes the action log.
 * `aborted` marks an import that was stopped half-way.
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
        mode: ImportMode;
        columns: string[];
        total_rows: number;
        created_products: number;
        updated_products: number;
        skipped_rows: number;
        error_rows: number;
      }>(
        `update imports i
         set error_rows = s.error_count,
             success_rows = i.created_products + i.updated_products,
             status = case when $3::boolean or s.error_count > 0 then 'failed' else 'completed' end
         from (
           select count(distinct row_number)::int as error_count
           from import_errors
           where import_id = $1 and company_id = $2
         ) s
         where i.id = $1 and i.company_id = $2 and i.status = 'validating'
         returning i.file_name, i.status, i.mode, i.columns, i.total_rows, i.created_products, i.updated_products,
                   i.skipped_rows, i.error_rows`,
        [id, companyId, aborted === true],
      );
      if (result.rowCount !== 1) throw new ActionError("Импорт не найден или уже завершён.", 404);
      const done = result.rows[0];
      const modeLabel = IMPORT_MODES.find((mode) => mode.value === done.mode)?.label ?? done.mode;
      await recordAudit(
        context,
        {
          action: "import.finish",
          entityType: "import",
          entityId: id,
          summary:
            `Импорт «${done.file_name}»${aborted === true ? " остановлен" : ""} (${modeLabel.toLowerCase()}): ` +
            `создано ${done.created_products}, обновлено ${done.updated_products}` +
            (done.skipped_rows > 0 ? `, пропущено ${done.skipped_rows}` : "") +
            `, строк с ошибками ${done.error_rows}`,
          details: {
            status: done.status,
            mode: done.mode,
            columns: done.columns,
            total_rows: done.total_rows,
            created: done.created_products,
            updated: done.updated_products,
            skipped: done.skipped_rows,
            error_rows: done.error_rows,
          },
        },
        client,
      );
    });
    return null;
  });
}
