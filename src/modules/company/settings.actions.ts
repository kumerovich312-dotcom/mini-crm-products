"use server";

import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import { currencyLabel } from "@/lib/money";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { getCompany } from "@/modules/catalog/queries";
import { MAX_SKU_DIGITS, MAX_SKU_NUMBER, MIN_SKU_DIGITS, SKU_PREFIX_PATTERN, formatSku } from "@/modules/catalog/sku-format";
import { posSummary } from "@/modules/pos/display";
import { workingEmployeeNames } from "@/modules/staff/queries";
import { listWarehouses } from "@/modules/stock/warehouses";
import { linkedEmployeesCount } from "@/modules/telegram/links";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import { ROLES, has } from "@/server/permissions";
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

export type CompanyProfileInput = { name: string; currency: string };

export type SkuSettingsInput = {
  skuPrefix: string;
  skuNumberDigits: number;
  /** null: leave the counter as it is (it moves on while products are created). */
  skuNextNumber: number | null;
  variantSkuMode: Company["variant_sku_mode"];
};

/** What «Настройки» shows next to each section; a section the user may not open is null or false. */
export type SettingsOverview = {
  company: { id: string; code: string | null; name: string; unit: string };
  /** «Компания» and «Артикулы и штрих-коды». */
  canManage: boolean;
  points: number | null;
  tills: { registers: number; qr: boolean } | null;
  roles: number;
  telegram: { linked: number; staff: number } | null;
  nextSku: string;
  catalog: boolean;
  money: boolean;
};

const CURRENCIES = ["KGS", "KZT", "USD", "EUR"];
const VARIANT_SKU_MODES: ReadonlyArray<Company["variant_sku_mode"]> = ["values", "number"];
const SETTING_LABELS: Record<string, string> = {
  name: "название",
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

/** Company settings and its logo. Every member may read them; `canManage` — may change. */
export async function getCompanySettings(): Promise<ActionResult<{ company: CompanySettings; logoUrl: string | null; canManage: boolean }>> {
  return runAction("Settings load error", async () => {
    const context = await requireCompany();
    const fullCompany = await getCompany(context.companyId);
    const company = pickSettings(fullCompany);
    const logoUrl = fullCompany.logo_path ? mediaPublicUrl(fullCompany.logo_path) : null;
    return { company, logoUrl, canManage: has(context, "settings.manage") };
  });
}

/** The list of settings: what each section holds now. Only what the user's rights let them open. */
export async function loadSettingsOverview(): Promise<ActionResult<SettingsOverview>> {
  return runAction("Settings overview load error", async () => {
    const context = await requireCompany();
    const pool = getPool();
    const [company, points, tills, telegram] = await Promise.all([
      getCompany(context.companyId),
      has(context, "stock.view") ? listWarehouses(context.companyId).then((list) => list.length) : null,
      has(context, "pos.registers") ? posSummary(pool, context.companyId) : null,
      has(context, "staff.view")
        ? Promise.all([linkedEmployeesCount(context.companyId), workingEmployeeNames(context.companyId)]).then(([linked, staff]) => ({
            linked,
            staff: staff.length,
          }))
        : null,
    ]);
    return {
      company: { id: company.id, code: company.company_code, name: company.name, unit: currencyLabel(company.currency) },
      canManage: has(context, "settings.manage"),
      points,
      tills,
      roles: ROLES.length,
      telegram,
      nextSku: formatSku(company.sku_prefix, company.sku_number_digits, company.sku_next_number),
      catalog: has(context, "catalog.structure"),
      money: has(context, "money.settings"),
    };
  });
}

/** Writes the changed columns of the company and the audit record; returns the saved settings. */
async function saveCompanyColumns(
  context: CompanyContext,
  set: string,
  values: unknown[],
): Promise<CompanySettings> {
  return withTransaction(async (client) => {
    const before = await client.query<CompanySettings>(`select ${SETTINGS_COLUMNS} from companies where id = $1 for update`, [context.companyId]);
    if (!before.rows[0]) throw new ActionError("Компания текущего пользователя не найдена.", 404);
    const result = await client.query<CompanySettings>(`update companies set ${set} where id = $1 returning ${SETTINGS_COLUMNS}`, [
      context.companyId,
      ...values,
    ]);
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
}

/** «Настройки → Компания»: the name and the currency. */
export async function updateCompanyProfile(input: CompanyProfileInput): Promise<ActionResult<CompanySettings>> {
  return runAction("Settings company save error", async () => {
    const context = await requirePermission("settings.manage");
    const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
    const currency = String(input?.currency ?? "").trim();
    if (!name) throw new ActionError("Название компании не должно быть пустым.");
    if (name.length > 120) throw new ActionError("Название компании — не больше 120 символов.");
    if (!CURRENCIES.includes(currency)) throw new ActionError("Выберите валюту из списка.");
    return saveCompanyColumns(context, "name = $2, currency = $3", [name, currency]);
  });
}

/**
 * «Настройки → Артикулы и штрих-коды»: the SKU rule (prefix, digits, next number, variant endings).
 * Existing SKUs do not change.
 */
export async function updateSkuSettings(input: SkuSettingsInput): Promise<ActionResult<CompanySettings>> {
  return runAction("Settings SKU save error", async () => {
    const context = await requirePermission("settings.manage");
    const skuPrefix = String(input?.skuPrefix ?? "").trim().toUpperCase();
    const skuNumberDigits = Number(input?.skuNumberDigits);
    const skuNextNumber = input?.skuNextNumber === null || input?.skuNextNumber === undefined ? null : Number(input.skuNextNumber);
    const variantSkuMode = input?.variantSkuMode;
    if (!SKU_PREFIX_PATTERN.test(skuPrefix)) throw new ActionError("Префикс артикула: латиница и цифры, 2–6 символов.");
    if (!Number.isInteger(skuNumberDigits) || skuNumberDigits < MIN_SKU_DIGITS || skuNumberDigits > MAX_SKU_DIGITS) {
      throw new ActionError(`Цифр в номере артикула: от ${MIN_SKU_DIGITS} до ${MAX_SKU_DIGITS}.`);
    }
    if (skuNextNumber !== null && (!Number.isSafeInteger(skuNextNumber) || skuNextNumber < 1 || skuNextNumber > MAX_SKU_NUMBER)) {
      throw new ActionError("Следующий номер артикула — целое число от 1.");
    }
    if (!VARIANT_SKU_MODES.includes(variantSkuMode)) throw new ActionError("Выберите, как называть артикулы вариантов.");
    return saveCompanyColumns(
      context,
      "sku_prefix = $2, sku_number_digits = $3, sku_next_number = coalesce($4::bigint, sku_next_number), variant_sku_mode = $5",
      [skuPrefix, skuNumberDigits, skuNextNumber, variantSkuMode],
    );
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
