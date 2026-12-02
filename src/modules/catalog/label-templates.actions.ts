"use server";

import type { PoolClient } from "pg";

import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { has } from "@/server/permissions";
import { getCompany, LABEL_TEMPLATE_COLUMNS, listLabelTemplates } from "@/modules/catalog/queries";
import {
  MAX_LABEL_TEMPLATES,
  labelSizeText,
  labelTemplateProblem,
  type LabelTemplate,
  type LabelTemplateSettings,
} from "@/modules/catalog/label-templates";

export type LabelTemplatesData = {
  templates: LabelTemplate[];
  canManage: boolean;
  companyName: string;
  currency: string;
  /** For the preview: the shop's SKU prefix. */
  skuPrefix: string;
};

export type LabelTemplateInput = LabelTemplateSettings & { id?: string | null; isDefault: boolean };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Field → column, in the order the log shows them. */
const COLUMNS: Array<[keyof LabelTemplateSettings, string]> = [
  ["name", "name"],
  ["paper", "paper"],
  ["widthMm", "width_mm"],
  ["heightMm", "height_mm"],
  ["paddingMm", "padding_mm"],
  ["align", "align"],
  ["showCompany", "show_company"],
  ["showName", "show_name"],
  ["nameLines", "name_lines"],
  ["showVariant", "show_variant"],
  ["showPrice", "show_price"],
  ["showSku", "show_sku"],
  ["showBarcode", "show_barcode"],
  ["showBarcodeDigits", "show_barcode_digits"],
  ["fontPt", "font_pt"],
  ["pricePt", "price_pt"],
  ["barcodeHeightMm", "barcode_height_mm"],
];

function oneDecimal(value: unknown) {
  const number = Number(String(value ?? "").replace(",", "."));
  return Number.isFinite(number) ? Math.round(number * 10) / 10 : Number.NaN;
}

function cleanInput(input: LabelTemplateInput): LabelTemplateSettings & { id: string | null; isDefault: boolean } {
  if (!input || typeof input !== "object") throw new ActionError("Некорректные данные шаблона.");
  const id = input.id === undefined || input.id === null || input.id === "" ? null : String(input.id);
  if (id !== null && !UUID_PATTERN.test(id)) throw new ActionError("Шаблон не найден.", 404);

  const value: LabelTemplateSettings = {
    name: String(input.name ?? "").trim(),
    paper: input.paper,
    widthMm: oneDecimal(input.widthMm),
    heightMm: oneDecimal(input.heightMm),
    paddingMm: oneDecimal(input.paddingMm),
    align: input.align,
    showCompany: input.showCompany === true,
    showName: input.showName === true,
    nameLines: Number(input.nameLines),
    showVariant: input.showVariant === true,
    showPrice: input.showPrice === true,
    showSku: input.showSku === true,
    showBarcode: input.showBarcode === true,
    showBarcodeDigits: input.showBarcodeDigits === true,
    fontPt: oneDecimal(input.fontPt),
    pricePt: oneDecimal(input.pricePt),
    barcodeHeightMm: oneDecimal(input.barcodeHeightMm),
  };
  const problem = labelTemplateProblem(value);
  if (problem) throw new ActionError(problem);
  return { ...value, id, isDefault: input.isDefault === true };
}

/** Locks every template of the company: saves and deletes then see one consistent set. */
async function lockTemplates(client: PoolClient, companyId: string) {
  const result = await client.query<LabelTemplate>(
    `select ${LABEL_TEMPLATE_COLUMNS} from label_templates where company_id = $1 order by created_at for update`,
    [companyId],
  );
  return result.rows;
}

/** Changes for the log: field → { from, to }, only what changed. */
function templateChanges(before: LabelTemplate, after: LabelTemplateSettings & { isDefault: boolean }) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [field] of COLUMNS) {
    if (before[field] !== after[field]) changes[field] = { from: before[field], to: after[field] };
  }
  if (before.isDefault !== after.isDefault) changes.isDefault = { from: before.isDefault, to: after.isDefault };
  return changes;
}

/** Templates for the label designer and whether the user may change them. */
export async function loadLabelTemplates(): Promise<ActionResult<LabelTemplatesData>> {
  return runAction("Label templates load error", async () => {
    const context = await requireCompany();
    const { companyId } = context;
    const [templates, company] = await Promise.all([listLabelTemplates(companyId), getCompany(companyId)]);
    return {
      templates,
      canManage: has(context, "labels.manage"),
      companyName: company.name,
      currency: company.currency,
      skuPrefix: company.sku_prefix,
    };
  });
}

/**
 * Creates or updates a label template. Exactly one template of the company is the default:
 * making this one the default takes it from the others; the default can't be switched off here.
 */
export async function saveLabelTemplate(input: LabelTemplateInput): Promise<ActionResult<LabelTemplate>> {
  return runAction("Label template save error", async () => {
    const context = await requirePermission("labels.manage");
    const { companyId } = context;
    const value = cleanInput(input);

    return withTransaction(async (client) => {
      const existing = await lockTemplates(client, companyId);
      const before = value.id ? existing.find((template) => template.id === value.id) : undefined;
      if (value.id && !before) throw new ActionError("Шаблон не найден. Обновите страницу.", 404);
      if (!before && existing.length >= MAX_LABEL_TEMPLATES) {
        throw new ActionError(`Шаблонов может быть не больше ${MAX_LABEL_TEMPLATES}.`);
      }
      if (existing.some((template) => template.id !== value.id && template.name === value.name)) {
        throw new ActionError(`Шаблон «${value.name}» уже есть. Назовите по-другому.`, 409);
      }
      if (before?.isDefault && !value.isDefault) {
        throw new ActionError("Это основной шаблон. Чтобы сменить основной, отметьте другой шаблон.");
      }
      // The first template of a company becomes the default by itself.
      const isDefault = value.isDefault || existing.length === 0;
      if (isDefault) {
        // Take the default from the other templates (all of them for a new one).
        await client.query(
          "update label_templates set is_default = false where company_id = $1 and is_default and ($2::uuid is null or id <> $2::uuid)",
          [companyId, value.id],
        );
      }

      const params = COLUMNS.map(([field]) => value[field]);
      const columns = COLUMNS.map(([, column]) => column);
      const saved = before
        ? await client.query<LabelTemplate>(
            `update label_templates
             set ${columns.map((column, index) => `${column} = $${index + 3}`).join(", ")},
                 is_default = $${columns.length + 3}
             where id = $1 and company_id = $2
             returning ${LABEL_TEMPLATE_COLUMNS}`,
            [before.id, companyId, ...params, isDefault],
          )
        : await client.query<LabelTemplate>(
            `insert into label_templates (company_id, ${columns.join(", ")}, is_default)
             values ($1, ${columns.map((_, index) => `$${index + 2}`).join(", ")}, $${columns.length + 2})
             returning ${LABEL_TEMPLATE_COLUMNS}`,
            [companyId, ...params, isDefault],
          );
      const template = saved.rows[0];

      if (before) {
        const changes = templateChanges(before, { ...value, isDefault });
        if (Object.keys(changes).length > 0) {
          await recordAudit(
            context,
            {
              action: "label_template.update",
              entityType: "label_template",
              entityId: template.id,
              summary:
                `Изменён шаблон этикетки «${template.name}» (${labelSizeText(template)})` +
                (changes.isDefault ? ", теперь основной" : ""),
              details: { changes },
            },
            client,
          );
        }
      } else {
        await recordAudit(
          context,
          {
            action: "label_template.create",
            entityType: "label_template",
            entityId: template.id,
            summary:
              `Создан шаблон этикетки «${template.name}» (${labelSizeText(template)})` +
              (template.isDefault ? ", основной" : ""),
          },
          client,
        );
      }
      return template;
    });
  });
}

/** Deletes a template. The default one can't be deleted (so neither can the last one): make another the default first. */
export async function deleteLabelTemplate(templateId: string): Promise<ActionResult<null>> {
  return runAction("Label template delete error", async () => {
    const context = await requirePermission("labels.manage");
    const { companyId } = context;
    if (typeof templateId !== "string" || !UUID_PATTERN.test(templateId)) {
      throw new ActionError("Шаблон не найден.", 404);
    }

    return withTransaction(async (client) => {
      const existing = await lockTemplates(client, companyId);
      const template = existing.find((item) => item.id === templateId);
      if (!template) throw new ActionError("Шаблон не найден. Обновите страницу.", 404);
      if (existing.length === 1) throw new ActionError("Это единственный шаблон: его нельзя удалить, только изменить.");
      if (template.isDefault) {
        throw new ActionError("Это основной шаблон. Чтобы удалить его, сначала сделайте основным другой шаблон.");
      }

      await client.query("delete from label_templates where id = $1 and company_id = $2", [templateId, companyId]);

      await recordAudit(
        context,
        {
          action: "label_template.delete",
          entityType: "label_template",
          entityId: templateId,
          summary: `Удалён шаблон этикетки «${template.name}» (${labelSizeText(template)})`,
        },
        client,
      );
      return null;
    });
  });
}
