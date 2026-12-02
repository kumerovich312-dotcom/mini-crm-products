"use server";

import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { listCustomFields } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import type { CustomField, CustomFieldType } from "@/types/database";

export type CustomFieldInput = {
  name: string;
  key: string;
  fieldType: CustomFieldType;
  unit: string | null;
  options: string[];
  isRequired: boolean;
  isVisibleInApi: boolean;
  sortOrder: number;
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
  };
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

export async function listCustomFieldDefinitions(): Promise<ActionResult<CustomField[]>> {
  return runAction("Custom fields list error", async () => {
    const { companyId } = await requireCompany();
    return listCustomFields(companyId);
  });
}

export async function createCustomField(input: CustomFieldInput): Promise<ActionResult<CustomField>> {
  return runAction("Custom field create error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const result = await client
        .query<CustomField>(
          `insert into custom_fields
             (company_id, name, key, field_type, unit, options, is_required, is_visible_in_api, sort_order)
           values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
           returning *`,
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
      const field = result.rows[0];
      await recordAudit(
        context,
        {
          action: "custom_field.create",
          entityType: "custom_field",
          entityId: field.id,
          summary: `Создано поле «${field.name}» (${field.key})`,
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
      const before = await client.query<CustomField>(
        "select * from custom_fields where id = $1 and company_id = $2 for update",
        [String(id), context.companyId],
      );
      if (!before.rows[0]) throw new ActionError("Поле не найдено.", 404);
      const result = await client
        .query<CustomField>(
          `update custom_fields
           set name = $3, key = $4, field_type = $5, unit = $6, options = $7::jsonb,
               is_required = $8, is_visible_in_api = $9, sort_order = $10
           where id = $1 and company_id = $2
           returning *`,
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
      const field = result.rows[0];
      const changes = diffFields(snapshot(before.rows[0]), snapshot(field));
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
