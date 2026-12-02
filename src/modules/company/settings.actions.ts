"use server";

import { stat } from "node:fs/promises";

import { getPool } from "@/lib/db/pool";
import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { logAppError } from "@/lib/errors";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { getCompany } from "@/modules/catalog/queries";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import type { Company } from "@/types/database";

export type CompanySettings = Pick<
  Company,
  "id" | "name" | "slug" | "sku_prefix" | "sku_random_digits" | "company_code" | "currency"
>;

export type CompanySettingsInput = {
  name: string;
  slug: string;
  skuPrefix: string;
  skuRandomDigits: number;
  currency: string;
};

const CURRENCIES = ["KGS", "KZT", "USD", "EUR"];
const SKU_RANDOM_DIGITS = [4, 5, 6];

function pickSettings(company: Company): CompanySettings {
  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    sku_prefix: company.sku_prefix,
    sku_random_digits: company.sku_random_digits,
    company_code: company.company_code,
    currency: company.currency,
  };
}

function cleanInput(input: CompanySettingsInput) {
  const name = String(input.name ?? "").trim();
  const slug = String(input.slug ?? "").trim().toLowerCase();
  const skuPrefix = String(input.skuPrefix ?? "").trim().toUpperCase();
  const skuRandomDigits = Number(input.skuRandomDigits);
  const currency = String(input.currency ?? "").trim();

  if (!name) throw new ActionError("Название компании не должно быть пустым.");
  if (!slug) throw new ActionError("Slug компании не должен быть пустым.");
  if (!/^[a-z0-9-]+$/.test(slug)) throw new ActionError("Slug может содержать латиницу, цифры и дефис.");
  if (!/^[A-Z0-9]{2,6}$/.test(skuPrefix)) throw new ActionError("Префикс: латиница и цифры, 2-6 символов.");
  if (!SKU_RANDOM_DIGITS.includes(skuRandomDigits)) {
    throw new ActionError("Длина случайной части SKU должна быть 4, 5 или 6.");
  }
  if (!CURRENCIES.includes(currency)) throw new ActionError("Выберите валюту из списка.");

  return { name, slug, skuPrefix, skuRandomDigits, currency };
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

/** Updates only the columns the settings page edits: name, slug, SKU prefix, SKU digits and currency. */
export async function updateCompanySettings(input: CompanySettingsInput): Promise<ActionResult<CompanySettings>> {
  return runAction("Settings company save error", async () => {
    const context = await requirePermission("settings.manage");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const before = await client.query<CompanySettings>(
        `select id, name, slug, sku_prefix, sku_random_digits, company_code, currency
         from companies where id = $1 for update`,
        [context.companyId],
      );
      if (!before.rows[0]) throw new ActionError("Компания текущего пользователя не найдена.", 404);

      const result = await client
        .query<CompanySettings>(
          `update companies
           set name = $2, slug = $3, sku_prefix = $4, sku_random_digits = $5, currency = $6
           where id = $1
           returning id, name, slug, sku_prefix, sku_random_digits, company_code, currency`,
          [context.companyId, value.name, value.slug, value.skuPrefix, value.skuRandomDigits, value.currency],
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
            summary: `Изменены настройки компании: ${Object.keys(changes).join(", ")}`,
            details: { changes },
          },
          client,
        );
      }
      return saved;
    });
  });
}

const LOGO_EXTENSIONS = /\.(png|jpe?g|webp)$/i;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/**
 * Makes a file already stored through /api/media/upload the company logo.
 * The file must be a PNG, JPEG or WebP image up to 2 MB in the company's `branding` folder.
 * SVG is not accepted: it can carry scripts and is served from the app's own origin.
 */
export async function setCompanyLogo(path: string): Promise<ActionResult<{ logoUrl: string }>> {
  return runAction("Company logo save error", async () => {
    const context = await requirePermission("settings.manage");
    const value = String(path ?? "");
    const folder = `${context.companyId}/branding/`;
    const fileName = value.startsWith(folder) ? value.slice(folder.length) : "";
    if (!fileName || fileName.length > 200 || /[/\\\0]/.test(fileName) || !LOGO_EXTENSIONS.test(fileName)) {
      throw new ActionError("Логотип должен быть файлом PNG, JPG или WebP.");
    }

    let size: number;
    try {
      const info = await stat(resolveMediaPath(value));
      if (!info.isFile()) throw new Error("not a file");
      size = info.size;
    } catch {
      throw new ActionError("Файл логотипа не найден. Загрузите его ещё раз.", 404);
    }
    if (size > MAX_LOGO_BYTES) throw new ActionError("Логотип должен быть не больше 2 МБ.");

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
