"use server";

import { randomBytes } from "node:crypto";

import QRCode from "qrcode";

import { getPool } from "@/lib/db/pool";
import { html, telegramBotUsername } from "@/lib/telegram";
import { getEmployee } from "@/modules/staff/queries";
import type { EmployeeRow } from "@/modules/staff/types";
import { abilitiesOf, accessProblem, hashLinkCode, NOTICE_COLUMNS, noticeAllowed } from "@/modules/telegram/links";
import { queueTelegram } from "@/modules/telegram/send";
import { NOTICES, TELEGRAM_LINK_HOURS, type NoticeKey, type TelegramInvite, type TelegramPanelData } from "@/modules/telegram/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import { has, ROLE_LABELS, type Permission } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

// «Telegram-бот» in the employee card: the link to connect a chat, the notifications it gets,
// switching it off.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireId(id: unknown): string {
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new ActionError("Сотрудник не найден.", 404);
  return id;
}

function problemOf(employee: EmployeeRow) {
  return accessProblem({
    user_id: employee.userId,
    role: employee.userId ? employee.role : null,
    disabled_at: employee.access === "closed" ? "closed" : null,
    fired_on: employee.firedOn,
  });
}

async function rightsOf(context: CompanyContext, employee: EmployeeRow): Promise<readonly Permission[]> {
  return employee.userId && employee.role ? loadPermissions(context.companyId, employee.role) : [];
}

/**
 * The bot acts with the employee's rights, so a chat may be connected only by the employee themself
 * or by someone who has all of those rights: an administrator cannot take the owner's bot.
 */
async function checkTarget(context: CompanyContext, employee: EmployeeRow) {
  if (employee.userId === context.userId) return;
  if (employee.isOwner) throw new ActionError("Telegram владельца подключает и настраивает только сам владелец.", 403);
  const rights = await rightsOf(context, employee);
  if (rights.some((permission) => !has(context, permission))) {
    throw new ActionError("У сотрудника есть права, которых нет у вас: Telegram ему подключает владелец.", 403);
  }
}

async function lockedEmployee(client: Parameters<typeof getEmployee>[2], context: CompanyContext, id: string) {
  const employee = await getEmployee(context.companyId, requireId(id), client, true);
  if (!employee) throw new ActionError("Сотрудник не найден.", 404);
  return employee;
}

/** The «Telegram-бот» block of the card. */
export async function loadTelegramPanel(employeeId: string): Promise<ActionResult<TelegramPanelData>> {
  return runAction("Telegram panel load error", async () => {
    const context = await requirePermission("staff.view");
    const employee = await getEmployee(context.companyId, requireId(employeeId));
    if (!employee) throw new ActionError("Сотрудник не найден.", 404);
    const pool = getPool();
    const [link, pending, permissions] = await Promise.all([
      pool.query<{ username: string | null; first_name: string | null; linked_at: string } & Record<string, unknown>>(
        `select username, first_name, linked_at, notify_low_stock, notify_orders, notify_cash_shortage, notify_day_summary
         from telegram_links where company_id = $1 and employee_id = $2`,
        [context.companyId, employee.id],
      ),
      pool.query<{ expires_at: string }>(
        `select max(expires_at) as expires_at from telegram_link_codes
         where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null and expires_at > now()`,
        [context.companyId, employee.id],
      ),
      rightsOf(context, employee),
    ]);
    const rights = { permissions };
    const row = link.rows[0];
    let manageNote: string | null = has(context, "staff.telegram") ? null : "Подключает и настраивает бот владелец или администратор.";
    if (!manageNote) {
      manageNote = await checkTarget(context, employee).then(
        () => null,
        (error: unknown) => (error instanceof ActionError ? error.message : "Настраивать бот этого сотрудника вам нельзя."),
      );
    }
    return {
      botUsername: telegramBotUsername(),
      blocked: problemOf(employee),
      roleLabel: employee.userId && employee.role ? ROLE_LABELS[employee.role] : null,
      link: row
        ? {
            username: row.username,
            firstName: row.first_name,
            linkedAt: row.linked_at,
            notify: Object.fromEntries(NOTICES.map((notice) => [notice.key, Boolean(row[NOTICE_COLUMNS[notice.key]])])) as Record<NoticeKey, boolean>,
          }
        : null,
      pendingUntil: row ? null : pending.rows[0]?.expires_at ?? null,
      abilities: abilitiesOf(rights),
      notices: NOTICES.map((notice) => ({ key: notice.key, label: notice.label, hint: notice.hint, allowed: noticeAllowed(rights, notice.key) })),
      canManage: manageNote === null,
      manageNote,
    };
  });
}

/** «Подключить Telegram»: a one-time link for 48 hours and its QR code; the older link stops working. */
export async function createTelegramInvite(employeeId: string): Promise<ActionResult<TelegramInvite>> {
  return runAction("Telegram invite error", async () => {
    const context = await requirePermission("staff.telegram");
    const bot = telegramBotUsername();
    if (!bot) throw new ActionError("Бот ещё не настроен на сервере: нужны TELEGRAM_BOT_TOKEN и TELEGRAM_BOT_USERNAME.");
    const code = randomBytes(24).toString("base64url");
    const result = await withTransaction(async (client) => {
      const employee = await lockedEmployee(client, context, employeeId);
      await checkTarget(context, employee);
      const problem = problemOf(employee);
      if (problem) throw new ActionError(problem);
      await client.query(
        `update telegram_link_codes set revoked_at = now()
         where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null`,
        [context.companyId, employee.id],
      );
      const inserted = await client.query<{ expires_at: string }>(
        `insert into telegram_link_codes (company_id, employee_id, code_hash, expires_at, created_by)
         values ($1, $2, $3, now() + make_interval(hours => $4), $5)
         returning expires_at`,
        [context.companyId, employee.id, hashLinkCode(code), TELEGRAM_LINK_HOURS, context.userId],
      );
      await recordAudit(
        context,
        {
          action: "employee.telegram_invite",
          entityType: "employee",
          entityId: employee.id,
          summary: `Ссылка для Telegram-бота: ${employee.fullName}`,
          details: { expiresAt: inserted.rows[0].expires_at },
        },
        client,
      );
      return inserted.rows[0].expires_at;
    });
    const url = `https://t.me/${bot}?start=${code}`;
    const qrSvg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0f172a", light: "#ffffff" } });
    return { url, qrSvg, expiresAt: result };
  });
}

/** A switch of «Уведомления». */
export async function setTelegramNotice(employeeId: string, key: NoticeKey, on: boolean): Promise<ActionResult<{ on: boolean }>> {
  return runAction("Telegram notice error", async () => {
    const context = await requirePermission("staff.telegram");
    const notice = NOTICES.find((item) => item.key === key);
    if (!notice || typeof on !== "boolean") throw new ActionError("Уведомление не найдено.");
    return withTransaction(async (client) => {
      const employee = await lockedEmployee(client, context, employeeId);
      await checkTarget(context, employee);
      if (on && !noticeAllowed({ permissions: await rightsOf(context, employee) }, key)) {
        throw new ActionError("Роль сотрудника не видит эти данные — уведомление не включить.");
      }
      const column = NOTICE_COLUMNS[key];
      const before = await client.query<{ value: boolean }>(
        `select ${column} as value from telegram_links where company_id = $1 and employee_id = $2 for update`,
        [context.companyId, employee.id],
      );
      if (!before.rows[0]) throw new ActionError("Telegram у сотрудника не подключён.", 404);
      if (before.rows[0].value === on) return { on };
      await client.query(`update telegram_links set ${column} = $3 where company_id = $1 and employee_id = $2`, [
        context.companyId,
        employee.id,
        on,
      ]);
      await recordAudit(
        context,
        {
          action: "employee.telegram_notice",
          entityType: "employee",
          entityId: employee.id,
          summary: `Telegram: «${notice.label}» — ${on ? "включено" : "выключено"} (${employee.fullName})`,
          details: { notice: key, before: before.rows[0].value, after: on },
        },
        client,
      );
      return { on };
    });
  });
}

/** «Отключить Telegram»: the chat stops getting anything and the bot no longer answers it. */
export async function disconnectTelegram(employeeId: string): Promise<ActionResult<{ disconnected: boolean }>> {
  return runAction("Telegram disconnect error", async () => {
    const context = await requirePermission("staff.telegram");
    return withTransaction(async (client) => {
      const employee = await lockedEmployee(client, context, employeeId);
      await checkTarget(context, employee);
      await client.query(
        `update telegram_link_codes set revoked_at = now()
         where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null`,
        [context.companyId, employee.id],
      );
      const removed = await client.query<{ chat_id: string; username: string | null }>(
        "delete from telegram_links where company_id = $1 and employee_id = $2 returning chat_id, username",
        [context.companyId, employee.id],
      );
      const link = removed.rows[0];
      if (!link) return { disconnected: false };
      await queueTelegram(
        {
          companyId: context.companyId,
          chatId: Number(link.chat_id),
          text: `Бот отключён для сотрудника <b>${html(employee.fullName)}</b>. Чтобы подключить снова, нужна новая ссылка из карточки сотрудника.`,
        },
        client,
      );
      await recordAudit(
        context,
        {
          action: "employee.telegram_unlink",
          entityType: "employee",
          entityId: employee.id,
          summary: `Отключён Telegram-бот: ${employee.fullName}${link.username ? ` (@${link.username})` : ""}`,
          details: { username: link.username },
        },
        client,
      );
      return { disconnected: true };
    });
  });
}
