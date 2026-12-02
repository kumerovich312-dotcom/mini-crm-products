"use server";

import type { PoolClient } from "pg";

import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { categoryPathLabel, flattenCategoryTree, slugify } from "@/modules/catalog/category-tree";
import { CUSTOM_FIELD_COLUMNS, listCategories, listCustomFields } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import type { Category, CustomField, CustomFieldType } from "@/types/database";

export type CustomFieldInput = {
  name: string;
  key: string;
  fieldType: CustomFieldType;
  unit: string | null;
  options: string[];
  isRequired: boolean;
  isVisibleInApi: boolean;
  sortOrder: number;
  /** Categories the characteristic applies to (with subcategories); empty: every category. */
  categoryIds: string[];
};

const FIELD_TYPES: readonly CustomFieldType[] = ["text", "number", "select", "boolean"];

function cleanInput(input: CustomFieldInput) {
  const name = String(input.name ?? "").trim();
  const key = String(input.key ?? "").trim();
  const fieldType = input.fieldType;
  const unit = String(input.unit ?? "").trim() || null;
  const sortOrder = Number(input.sortOrder);

  if (!name) throw new ActionError("Название не должно быть пустым.");
  if (!key) throw new ActionError("Ключ не должен быть пустым.");
  if (!/^[a-zA-Z0-9_]+$/.test(key)) throw new ActionError("Ключ: только латиница, цифры и underscore.");
  if (!FIELD_TYPES.includes(fieldType)) throw new ActionError("Выберите корректный тип поля.");
  if (!Number.isInteger(sortOrder)) throw new ActionError("Порядок должен быть числом.");

  const rawCategories: unknown[] = Array.isArray(input.categoryIds) ? input.categoryIds : [];
  const categoryIds = [...new Set(rawCategories.map((id) => String(id ?? "")))];
  if (categoryIds.length > MAX_FIELD_CATEGORIES || categoryIds.some((id) => !UUID_PATTERN.test(id))) {
    throw new ActionError("Категория не найдена. Обновите страницу.");
  }

  let options: string[] = [];
  if (fieldType === "select") {
    const raw: unknown[] = Array.isArray(input.options) ? input.options : [];
    options = raw.map((option) => String(option ?? "").trim()).filter(Boolean);
    if (options.length < 2) throw new ActionError("Для списка нужно минимум 2 варианта.");
  }

  return {
    name,
    key,
    fieldType,
    unit,
    options,
    isRequired: Boolean(input.isRequired),
    isVisibleInApi: Boolean(input.isVisibleInApi),
    sortOrder,
    categoryIds,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FIELD_CATEGORIES = 300;

/** Names of the given categories of the company, in the given order; throws if one isn't there. */
async function categoryNames(client: PoolClient, companyId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const result = await client.query<{ id: string; name: string }>(
    "select id, name from categories where company_id = $1 and id = any($2::uuid[])",
    [companyId, ids],
  );
  const names = new Map(result.rows.map((row) => [row.id, row.name]));
  if (names.size !== ids.length) throw new ActionError("Категория не найдена. Обновите страницу.");
  return ids.map((id) => names.get(id)!);
}

/** The categories of a characteristic for the log: names, or "все категории". */
function categoriesText(names: string[]) {
  return names.length > 0 ? names.join(", ") : "все категории";
}

/** Replaces the categories of a characteristic. */
async function setFieldCategories(client: PoolClient, companyId: string, fieldId: string, categoryIds: string[]) {
  await client.query(
    "delete from custom_field_categories where company_id = $1 and custom_field_id = $2 and not (category_id = any($3::uuid[]))",
    [companyId, fieldId, categoryIds],
  );
  await client.query(
    `insert into custom_field_categories (company_id, custom_field_id, category_id)
     select $1, $2, unnest($3::uuid[])
     on conflict (custom_field_id, category_id) do nothing`,
    [companyId, fieldId, categoryIds],
  );
}

/**
 * Products whose variants differ by this characteristic must stay in its categories: otherwise
 * their card could not be saved. Checked after the new categories are written.
 */
async function assertAxisProductsCovered(client: PoolClient, companyId: string, field: { id: string; name: string }) {
  const result = await client.query<{ product: string; category: string | null; total: number }>(
    `select p.name as product, c.name as category, count(*) over () as total
     from products p
     left join categories c on c.id = p.category_id and c.company_id = p.company_id
     where p.company_id = $1
       and exists (
         select 1 from product_variants v
         where v.company_id = p.company_id and v.product_id = p.id and v.options ? $2::text)
       and not exists (select 1 from catalog_category_field_ids(p.company_id, p.category_id) a where a = $2::uuid)
     order by p.name
     limit 3`,
    [companyId, field.id],
  );
  if (result.rows.length === 0) return;
  const total = Number(result.rows[0].total);
  const shown = result.rows.map((row) => `«${row.product}» (${row.category ?? "без категории"})`).join(", ");
  throw new ActionError(
    `По характеристике «${field.name}» различаются варианты товаров не из выбранных категорий: ${shown}` +
      (total > result.rows.length ? ` и ещё ${total - result.rows.length}` : "") +
      ". Добавьте их категории или уберите у этих товаров варианты.",
  );
}

async function loadField(client: PoolClient, companyId: string, id: string) {
  const result = await client.query<CustomField>(
    `select ${CUSTOM_FIELD_COLUMNS} from custom_fields f where f.id = $1 and f.company_id = $2`,
    [id, companyId],
  );
  return result.rows[0];
}

/** Turns unique-constraint violations on (company_id, name) / (company_id, key) into readable messages. */
function translateUniqueViolation(error: unknown): never {
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  if (code === "23505" && typeof constraint === "string") {
    if (constraint.includes("name")) throw new ActionError("Поле с таким названием уже есть в этой компании.", 409);
    if (constraint.includes("key")) throw new ActionError("Поле с таким техническим ключом уже есть в этой компании.", 409);
  }
  throw error;
}

export type CustomFieldsPageData = { fields: CustomField[]; categories: Category[] };

/** The characteristics page: every characteristic and the categories to link them to. */
export async function loadCustomFieldsPage(): Promise<ActionResult<CustomFieldsPageData>> {
  return runAction("Custom fields page load error", async () => {
    const { companyId } = await requireCompany();
    const [fields, categories] = await Promise.all([listCustomFields(companyId), listCategories(companyId)]);
    return { fields, categories };
  });
}

async function insertField(client: PoolClient, context: CompanyContext, value: ReturnType<typeof cleanInput>) {
  const result = await client
    .query<CustomField>(
      `insert into custom_fields
         (company_id, name, key, field_type, unit, options, is_required, is_visible_in_api, sort_order)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       returning id`,
      [
        context.companyId,
        value.name,
        value.key,
        value.fieldType,
        value.unit,
        JSON.stringify(value.options),
        value.isRequired,
        value.isVisibleInApi,
        value.sortOrder,
      ],
    )
    .catch(translateUniqueViolation);
  const names = await categoryNames(client, context.companyId, value.categoryIds);
  await setFieldCategories(client, context.companyId, result.rows[0].id, value.categoryIds);
  const field = await loadField(client, context.companyId, result.rows[0].id);
  await recordAudit(
    context,
    {
      action: "custom_field.create",
      entityType: "custom_field",
      entityId: field.id,
      summary: `Создано поле «${field.name}» (${field.key}) — ${categoriesText(names)}`,
    },
    client,
  );
  return field;
}

export async function createCustomField(input: CustomFieldInput): Promise<ActionResult<CustomField>> {
  return runAction("Custom field create error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction((client) => insertField(client, context, value));
  });
}

export type CategoryFieldInput = {
  /** The category the characteristic is for (with its subcategories); null: every product. */
  categoryId: string | null;
  name: string;
  fieldType: CustomFieldType;
  unit: string | null;
  options: string[];
  isRequired: boolean;
  isVisibleInApi: boolean;
};

/**
 * A characteristic made from the products list for the chosen category. The technical key and
 * the position are chosen here: the key from the name in Latin letters, the position last.
 */
export async function createFieldForCategory(input: CategoryFieldInput): Promise<ActionResult<CustomField>> {
  return runAction("Category field create error", async () => {
    const context = await requirePermission("catalog.structure");
    const categoryId = input.categoryId ? String(input.categoryId) : null;
    return withTransaction(async (client) => {
      // One new characteristic at a time per company, so two people don't pick the same key.
      await client.query("select pg_advisory_xact_lock(7310003, hashtext($1::text))", [context.companyId]);
      const taken = await client.query<{ key: string; sort_order: number }>(
        "select key, sort_order from custom_fields where company_id = $1",
        [context.companyId],
      );
      const keys = new Set(taken.rows.map((row) => row.key));
      const base = slugify(String(input.name ?? "")).replaceAll("-", "_").slice(0, 50) || "field";
      let key = base;
      for (let suffix = 2; keys.has(key); suffix += 1) key = `${base}_${suffix}`;
      const sortOrder = Math.max(0, ...taken.rows.map((row) => row.sort_order)) + 1;
      const value = cleanInput({
        name: input.name,
        key,
        fieldType: input.fieldType,
        unit: input.fieldType === "number" ? input.unit : null,
        options: input.options,
        isRequired: input.isRequired,
        isVisibleInApi: input.isVisibleInApi,
        sortOrder,
        categoryIds: categoryId ? [categoryId] : [],
      });
      return insertField(client, context, value);
    });
  });
}

/** Adds a category to a characteristic that already exists ("Мощность" for "Инструменты" too). */
export async function addFieldToCategory(fieldId: string, categoryId: string): Promise<ActionResult<CustomField>> {
  return runAction("Field category add error", async () => {
    const context = await requirePermission("catalog.structure");
    const id = String(fieldId ?? "");
    const category = String(categoryId ?? "");
    if (!UUID_PATTERN.test(id)) throw new ActionError("Поле не найдено.", 404);
    if (!UUID_PATTERN.test(category)) throw new ActionError("Категория не найдена. Обновите страницу.");
    return withTransaction(async (client) => {
      const locked = await client.query("select 1 from custom_fields where id = $1 and company_id = $2 for update", [
        id,
        context.companyId,
      ]);
      if (locked.rowCount !== 1) throw new ActionError("Поле не найдено.", 404);
      const before = await loadField(client, context.companyId, id);
      if (before.category_ids.length === 0) throw new ActionError(`«${before.name}» уже есть у всех товаров.`);
      if (before.category_ids.includes(category)) return before;
      const beforeNames = await categoryNames(client, context.companyId, before.category_ids);
      const [categoryName] = await categoryNames(client, context.companyId, [category]);
      await setFieldCategories(client, context.companyId, id, [...before.category_ids, category]);
      const field = await loadField(client, context.companyId, id);
      const tree = flattenCategoryTree(await listCategories(context.companyId));
      const path = tree.find((row) => row.id === category);
      await recordAudit(
        context,
        {
          action: "custom_field.update",
          entityType: "custom_field",
          entityId: id,
          summary: `Поле «${field.name}» добавлено в категорию «${path ? categoryPathLabel(path) : categoryName}»`,
          details: { changes: { categories: { from: categoriesText(beforeNames), to: categoriesText([...beforeNames, categoryName]) } } },
        },
        client,
      );
      return field;
    });
  });
}

type FieldSnapshot = Pick<
  CustomField,
  "name" | "key" | "field_type" | "unit" | "options" | "is_required" | "is_visible_in_api" | "sort_order"
>;

function snapshot(field: CustomField): FieldSnapshot {
  const { name, key, field_type, unit, options, is_required, is_visible_in_api, sort_order } = field;
  return { name, key, field_type, unit, options, is_required, is_visible_in_api, sort_order };
}

export async function updateCustomField(id: string, input: CustomFieldInput): Promise<ActionResult<CustomField>> {
  return runAction("Custom field update error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const locked = await client.query(
        "select 1 from custom_fields where id = $1 and company_id = $2 for update",
        [String(id), context.companyId],
      );
      if (locked.rowCount !== 1) throw new ActionError("Поле не найдено.", 404);
      const before = await loadField(client, context.companyId, String(id));
      const beforeNames = await categoryNames(client, context.companyId, before.category_ids);
      const afterNames = await categoryNames(client, context.companyId, value.categoryIds);
      const result = await client
        .query<CustomField>(
          `update custom_fields
           set name = $3, key = $4, field_type = $5, unit = $6, options = $7::jsonb,
               is_required = $8, is_visible_in_api = $9, sort_order = $10
           where id = $1 and company_id = $2
           returning id`,
          [
            String(id),
            context.companyId,
            value.name,
            value.key,
            value.fieldType,
            value.unit,
            JSON.stringify(value.options),
            value.isRequired,
            value.isVisibleInApi,
            value.sortOrder,
          ],
        )
        .catch(translateUniqueViolation);
      await setFieldCategories(client, context.companyId, result.rows[0].id, value.categoryIds);
      const field = await loadField(client, context.companyId, result.rows[0].id);
      await assertAxisProductsCovered(client, context.companyId, field);
      const changes = diffFields(
        { ...snapshot(before), categories: categoriesText(beforeNames) },
        { ...snapshot(field), categories: categoriesText(afterNames) },
      );
      if (Object.keys(changes).length > 0) {
        await recordAudit(
          context,
          {
            action: "custom_field.update",
            entityType: "custom_field",
            entityId: field.id,
            summary: `Изменено поле «${field.name}»`,
            details: { changes },
          },
          client,
        );
      }
      return field;
    });
  });
}

async function setFlag(
  id: string,
  column: "is_required" | "is_visible_in_api",
  value: boolean,
  describe: (name: string) => string,
) {
  const context = await requirePermission("catalog.structure");
  await withTransaction(async (client) => {
    const result = await client.query<{ name: string }>(
      `update custom_fields set ${column} = $3 where id = $1 and company_id = $2 returning name`,
      [String(id), context.companyId, value],
    );
    if (result.rowCount !== 1) throw new ActionError("Поле не найдено.", 404);
    await recordAudit(
      context,
      {
        action: "custom_field.update",
        entityType: "custom_field",
        entityId: String(id),
        summary: describe(result.rows[0].name),
        details: { changes: { [column]: { from: !value, to: value } } },
      },
      client,
    );
  });
  return null;
}

export async function setCustomFieldRequired(id: string, isRequired: boolean): Promise<ActionResult<null>> {
  return runAction("Custom field required toggle error", () =>
    setFlag(id, "is_required", Boolean(isRequired), (name) =>
      isRequired ? `Поле «${name}» стало обязательным` : `Поле «${name}» стало необязательным`,
    ),
  );
}

export async function setCustomFieldVisibleInApi(id: string, isVisibleInApi: boolean): Promise<ActionResult<null>> {
  return runAction("Custom field API toggle error", () =>
    setFlag(id, "is_visible_in_api", Boolean(isVisibleInApi), (name) =>
      isVisibleInApi ? `Поле «${name}» показывается в API` : `Поле «${name}» скрыто из API`,
    ),
  );
}

export async function deleteCustomField(id: string): Promise<ActionResult<null>> {
  return runAction("Custom field delete error", async () => {
    const context = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const result = await client.query<{ name: string; key: string }>(
        "delete from custom_fields where id = $1 and company_id = $2 returning name, key",
        [String(id), context.companyId],
      );
      if (result.rowCount !== 1) throw new ActionError("Поле не найдено.", 404);
      const { name, key } = result.rows[0];
      await recordAudit(
        context,
        {
          action: "custom_field.delete",
          entityType: "custom_field",
          entityId: String(id),
          summary: `Удалено поле «${name}» (${key}) вместе со значениями у товаров`,
        },
        client,
      );
    });
    return null;
  });
}
