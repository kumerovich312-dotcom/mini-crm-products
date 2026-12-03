// Who sees and moves which money. No "use server": helpers for the money actions.

import type { PoolClient } from "pg";

import { getOwnPoint } from "@/modules/staff/queries";
import type { OwnPoint } from "@/modules/staff/types";
import { ActionError, requireCompany, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

export type MoneyAccess = {
  /** All places, all operations, the month report. */
  full: boolean;
  /** Any operation: bank, cashless, transfers, opening balances. */
  manage: boolean;
  /** Work at a cash desk. */
  cash: boolean;
  cancel: boolean;
  settings: boolean;
  suppliers: boolean;
  pay: boolean;
  ownPoint: OwnPoint | null;
  /** Points whose cash desks the user works with: «Только своя точка» — that one; null — every point. */
  points: string[] | null;
};

export async function moneyAccess(context: CompanyContext, client?: PoolClient): Promise<MoneyAccess> {
  const ownPoint = await getOwnPoint(context.companyId, context.userId, client);
  return {
    full: has(context, "money.view"),
    manage: has(context, "money.manage"),
    cash: has(context, "money.cash"),
    cancel: has(context, "money.cancel"),
    settings: has(context, "money.settings"),
    suppliers: has(context, "suppliers.view"),
    pay: has(context, "suppliers.pay"),
    ownPoint,
    points: ownPoint?.only ? [ownPoint.warehouseId] : null,
  };
}

/**
 * «Касса» and «Операции» open for those who see all money or work at a cash desk (`see`);
 * an operation is written by those who work at a cash desk or make any operations (`work`).
 */
export async function requireMoneyContext(need: "see" | "work"): Promise<CompanyContext> {
  const context = await requireCompany();
  const allowed =
    need === "see" ? has(context, "money.view") || has(context, "money.cash") : has(context, "money.cash") || has(context, "money.manage");
  if (!allowed) throw new ActionError("Недостаточно прав для этого действия.", 403);
  return context;
}

/** «Касса» and «Операции» open for those who see all money or work at a cash desk. */
export function requireMoneyPages(access: MoneyAccess) {
  if (!access.full && !access.cash) throw new ActionError("Недостаточно прав для этого действия.", 403);
}

/** Whether the user works with the cash desk of this point. */
export function worksAtDesk(access: MoneyAccess, warehouseId: string): boolean {
  return access.points === null || access.points.includes(warehouseId);
}

export function requireDesk(access: MoneyAccess, warehouseId: string, pointName: string) {
  if (!worksAtDesk(access, warehouseId)) {
    throw new ActionError(
      `Вы работаете только с кассой своей точки «${access.ownPoint?.warehouseName ?? ""}». Касса «${pointName}» — другой точки.`,
      403,
    );
  }
}

/** "3 500", "1250,50" → 3500, 1250.5; null when it is not a positive sum with up to 2 decimals. */
export function parseAmount(value: unknown): number | null {
  const text = String(value ?? "")
    .replace(/[\s  ]/g, "")
    .replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0 || number >= 1e12) return null;
  return number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function requireUuid(value: unknown, message: string): string {
  if (!isUuid(value)) throw new ActionError(message, 404);
  return value;
}

export function cleanText(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return null;
  if (text.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return text;
}

/** Multi-line text (реквизиты): lines kept, spaces inside lines collapsed. */
export function cleanLines(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const text = value
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .join("\n")
    .trim();
  if (!text) return null;
  if (text.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return text;
}

export function cleanDate(value: unknown, label = "Дата"): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ActionError(`${label}: укажите дату.`);
  }
  return value;
}

export const actorName = (context: CompanyContext) => context.fullName?.trim() || context.login;

/** 3500 → "3 500". */
export function sum(value: number): string {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
}

/** What the screens show and hide. */
export function moneyRights(access: MoneyAccess) {
  return {
    full: access.full,
    manage: access.manage,
    cancel: access.cancel,
    settings: access.settings,
    suppliers: access.suppliers,
    pay: access.pay,
  };
}

/** "0", "24 150" → 0, 24150: what was counted in a cash desk (zero allowed). */
export function parseCounted(value: unknown): number | null {
  const text = String(value ?? "")
    .replace(/[\s  ]/g, "")
    .replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number < 1e12 ? number : null;
}
