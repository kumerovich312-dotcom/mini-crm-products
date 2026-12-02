"use server";

import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import { logAppError } from "@/lib/errors";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { getCompany } from "@/modules/catalog/queries";
import { MAX_SKU_DIGITS, MAX_SKU_NUMBER, MIN_SKU_DIGITS, SKU_PREFIX_PATTERN } from "@/modules/catalog/sku-format";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { assertStoredImage } from "@/server/stored-image";
import type { Company } from "@/types/database";

export type CompanySettings = Pick<
  Company,
  | "id"
  | "name"
  | "slug"
  | "sku_prefix"
  | "sku_number_digits"
  | "sku_next_number"
  | "variant_sku_mode"
  | "barcode_next_number"
  | "company_code"
  | "currency"
>;

export type CompanySettingsInput = {
  name: string;
  slug: string;
  skuPrefix: string;
  skuNumberDigits: number;
  /** null: leave the counter as it is (it moves on while products are created). */
  skuNextNumber: number | null;
  variantSkuMode: Company["variant_sku_mode"];
  currency: string;
};

const CURRENCIES = ["KGS", "KZT", "USD", "EUR"];
const VARIANT_SKU_MODES: ReadonlyArray<Company["variant_sku_mode"]> = ["values", "number"];
const SETTING_LABELS: Record<string, string> = {
  name: "название",
  slug: "адрес",
  sku_prefix: "префикс артикула",
  sku_number_digits: "цифр в номере артикула",
  sku_next_number: "следующий номер артикула",
  variant_sku_mode: "артикулы вариантов",
  currency: "валюта",
};
const SETTINGS_COLUMNS =
  "id, name, slug, sku_prefix, sku_number_digits, sku_next_number, variant_sku_mode, barcode_next_number, company_code, currency";

function pickSettings(company: Company): CompanySettings {
  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    sku_prefix: company.sku_prefix,
    sku_number_digits: company.sku_number_digits,
    sku_next_number: company.sku_next_number,
    variant_sku_mode: company.variant_sku_mode,
    barcode_next_number: company.barcode_next_number,
    company_code: company.company_code,
    currency: company.currency,
  };
}

function cleanInput(input: CompanySettingsInput) {
  const name = String(input.name ?? "").trim();
  const slug = String(input.slug ?? "").trim().toLowerCase();
  const skuPrefix = String(input.skuPrefix ?? "").trim().toUpperCase();
  const skuNumberDigits = Number(input.skuNumberDigits);
  const skuNextNumber = input.skuNextNumber === null || input.skuNextNumber === undefined ? null : Number(input.skuNextNumber);
  const variantSkuMode = input.variantSkuMode;
  const currency = String(input.currency ?? "").trim();

  if (!name) throw new ActionError("Название компании не должно быть пустым.");
  if (!slug) throw new ActionError("Slug компании не должен быть пустым.");
  if (!/^[a-z0-9-]+$/.test(slug)) throw new ActionError("Slug может содержать латиницу, цифры и дефис.");
  if (!SKU_PREFIX_PATTERN.test(skuPrefix)) throw new ActionError("Префикс артикула: латиница и цифры, 2–6 символов.");
  if (!Number.isInteger(skuNumberDigits) || skuNumberDigits < MIN_SKU_DIGITS || skuNumberDigits > MAX_SKU_DIGITS) {
    throw new ActionError(`Цифр в номере артикула: от ${MIN_SKU_DIGITS} до ${MAX_SKU_DIGITS}.`);
  }
  if (skuNextNumber !== null && (!Number.isSafeInteger(skuNextNumber) || skuNextNumber < 1 || skuNextNumber > MAX_SKU_NUMBER)) {
    throw new ActionError("Следующий номер артикула — целое число от 1.");
  }
  if (!VARIANT_SKU_MODES.includes(variantSkuMode)) throw new ActionError("Выберите, как называть артикулы вариантов.");
  if (!CURRENCIES.includes(currency)) throw new ActionError("Выберите валюту из списка.");

  return { name, slug, skuPrefix, skuNumberDigits, skuNextNumber, variantSkuMode, currency };
}

/** Company settings and whether a Telegram chat is connected. Readable by every member of the company. */
export async function getCompanySettings(): Promise<
  ActionResult<{ company: CompanySettings; isTelegramConnected: boolean; logoUrl: string | null }>
> {
  return runAction("Settings load error", async () => {
    const { companyId } = await requireCompany();
    const fullCompany = await getCompany(companyId);
    const company = pickSettings(fullCompany);
    const logoUrl = fullCompany.logo_path ? mediaPublicUrl(fullCompany.logo_path) : null;

    let isTelegramConnected = false;
    try {
      const result = await getPool().query<{ connected: boolean }>(
        `select exists (
           select 1 from telegram_connections where company_id = $1 and is_active
         ) as connected`,
        [companyId],
      );
      isTelegramConnected = result.rows[0]?.connected ?? false;
    } catch (error) {
      // The connection status is informational; the settings form still loads without it.
      logAppError("Settings telegram connection load error", error);
    }

    return { company, isTelegramConnected, logoUrl };
  });
}

/**
 * Updates only the columns the settings page edits: name, slug, currency and the SKU rule
 * (prefix, digits, next number, variant endings). Existing SKUs do not change.
 */
export async function updateCompanySettings(input: CompanySettingsInput): Promise<ActionResult<CompanySettings>> {
  return runAction("Settings company save error", async () => {
    const context = await requirePermission("settings.manage");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const before = await client.query<CompanySettings>(
        `select ${SETTINGS_COLUMNS} from companies where id = $1 for update`,
        [context.companyId],
      );
      if (!before.rows[0]) throw new ActionError("Компания текущего пользователя не найдена.", 404);

      const result = await client
        .query<CompanySettings>(
          `update companies
           set name = $2, slug = $3, sku_prefix = $4, sku_number_digits = $5,
               sku_next_number = coalesce($6::bigint, sku_next_number), variant_sku_mode = $7, currency = $8
           where id = $1
           returning ${SETTINGS_COLUMNS}`,
          [
            context.companyId,
            value.name,
            value.slug,
            value.skuPrefix,
            value.skuNumberDigits,
            value.skuNextNumber,
            value.variantSkuMode,
            value.currency,
          ],
        )
        .catch((error: unknown) => {
          const { code, constraint } = error as { code?: unknown; constraint?: unknown };
          if (code === "23505" && typeof constraint === "string" && constraint.includes("slug")) {
            throw new ActionError("Компания с таким slug уже существует.", 409);
          }
          throw error;
        });
      const saved = result.rows[0];

      const changes = diffFields(before.rows[0], saved);
      if (Object.keys(changes).length > 0) {
        await recordAudit(
          context,
          {
            action: "settings.update",
            entityType: "company",
            entityId: context.companyId,
            summary: `Изменены настройки компании: ${Object.keys(changes)
              .map((key) => SETTING_LABELS[key] ?? key)
              .join(", ")}`,
            details: { changes },
          },
          client,
        );
      }
      return saved;
    });
  });
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/**
 * Makes a file already stored through /api/media/upload the company logo:
 * a PNG, JPEG or WebP image up to 2 MB in the company's `branding` folder.
 */
export async function setCompanyLogo(path: string): Promise<ActionResult<{ logoUrl: string }>> {
  return runAction("Company logo save error", async () => {
    const context = await requirePermission("settings.manage");
    const value = await assertStoredImage(context.companyId, path, {
      folder: "branding",
      maxBytes: MAX_LOGO_BYTES,
      label: "Логотип",
    });

    await withTransaction(async (client) => {
      const result = await client.query<{ logo_path: string | null }>(
        `update companies c set logo_path = $2
         from (select logo_path from companies where id = $1 for update) old
         where c.id = $1
         returning old.logo_path`,
        [context.companyId, value],
      );
      if (result.rowCount !== 1) throw new ActionError("Компания текущего пользователя не найдена.", 404);
      await recordAudit(
        context,
        {
          action: "settings.update",
          entityType: "company",
          entityId: context.companyId,
          summary: result.rows[0].logo_path ? "Заменён логотип компании" : "Загружен логотип компании",
          details: { changes: { logo_path: { from: result.rows[0].logo_path, to: value } } },
        },
        client,
      );
    });
    return { logoUrl: mediaPublicUrl(value) };
  });
}

/** Removes the company logo; the side menu falls back to the first letter of the company name. */
export async function removeCompanyLogo(): Promise<ActionResult<null>> {
  return runAction("Company logo remove error", async () => {
    const context = await requirePermission("settings.manage");
    await withTransaction(async (client) => {
      const result = await client.query<{ logo_path: string | null }>(
        `update companies c set logo_path = null
         from (select logo_path from companies where id = $1 for update) old
         where c.id = $1
         returning old.logo_path`,
        [context.companyId],
      );
      if (result.rowCount !== 1) throw new ActionError("Компания текущего пользователя не найдена.", 404);
      if (result.rows[0].logo_path) {
        await recordAudit(
          context,
          {
            action: "settings.update",
            entityType: "company",
            entityId: context.companyId,
            summary: "Удалён логотип компании",
            details: { changes: { logo_path: { from: result.rows[0].logo_path, to: null } } },
          },
          client,
        );
      }
    });
    return null;
  });
}
