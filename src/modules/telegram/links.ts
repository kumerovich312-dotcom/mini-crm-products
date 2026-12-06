import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { todayInAppZone } from "@/lib/dates";
import { BOT_ABILITIES, NOTICES, type NoticeKey } from "@/modules/telegram/types";
import type { ActingUser } from "@/server/acting";
import { recordAudit } from "@/server/audit";
import { has, isRole, ROLE_LABELS, type Permission } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

// Chats of the staff bot and the people behind them. A chat works with the rights of its employee's
// login; closed access or dismissal stops it at once. No "use server": server code only.

type Runner = Pool | PoolClient;
type Rights = { permissions: readonly Permission[] };

export const NOTICE_COLUMNS: Record<NoticeKey, string> = {
  low_stock: "notify_low_stock",
  orders: "notify_orders",
  cash_shortage: "notify_cash_shortage",
  day_summary: "notify_day_summary",
};

export function hashLinkCode(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

export function noticeAllowed(rights: Rights, key: NoticeKey) {
  const notice = NOTICES.find((item) => item.key === key);
  return Boolean(notice && notice.needs.some((permission) => has(rights, permission)));
}

export function abilitiesOf(rights: Rights) {
  return BOT_ABILITIES.map((item) => ({ key: item.key, label: item.label, on: item.needs.every((permission) => has(rights, permission)) }));
}

/** Switched on when a chat is connected: what the role usually needs every day. */
export function defaultNotices(rights: Rights): Record<NoticeKey, boolean> {
  return {
    low_stock: has(rights, "stock.min"),
    orders: has(rights, "orders.manage"),
    cash_shortage: has(rights, "money.view"),
    day_summary: has(rights, "money.manage"),
  };
}

type PersonRow = {
  link_id: string;
  company_id: string;
  company_name: string;
  employee_id: string;
  employee_name: string;
  warehouse_id: string | null;
  own_point_only: boolean;
  fired_on: string | null;
  user_id: string | null;
  role: string | null;
  full_name: string | null;
  disabled_at: string | null;
  login: string | null;
  notify_low_stock: boolean;
  notify_orders: boolean;
  notify_cash_shortage: boolean;
  notify_day_summary: boolean;
};

export type ChatPerson = {
  linkId: string;
  companyId: string;
  companyName: string;
  employeeId: string;
  employeeName: string;
  /** The employee's own point; null — all points. */
  warehouseId: string | null;
  roleLabel: string;
  actor: ActingUser;
  permissions: readonly Permission[];
  notify: Record<NoticeKey, boolean>;
};

const PERSON_SELECT = `
  select l.id as link_id, l.company_id, c.name as company_name, e.id as employee_id, e.full_name as employee_name,
         e.warehouse_id, e.own_point_only, e.fired_on, e.user_id, pr.role, pr.full_name, pr.disabled_at,
         coalesce(u.phone, u.email) as login,
         l.notify_low_stock, l.notify_orders, l.notify_cash_shortage, l.notify_day_summary
  from telegram_links l
  join companies c on c.id = l.company_id
  join employees e on e.id = l.employee_id and e.company_id = l.company_id
  left join profiles pr on pr.company_id = l.company_id and pr.user_id = e.user_id
  left join users u on u.id = e.user_id`;

/** Why the employee cannot use the bot now; null — they can. */
export function accessProblem(row: { user_id: string | null; role: string | null; disabled_at: string | null; fired_on: string | null }) {
  if (row.fired_on && row.fired_on <= todayInAppZone()) return "Сотрудник уволен — бот для него закрыт.";
  if (!row.user_id || !row.role) return "У сотрудника нет входа в систему: бот работает по его правам.";
  if (row.disabled_at) return "Доступ сотрудника в систему закрыт — бот тоже не отвечает.";
  return null;
}

async function toPerson(row: PersonRow): Promise<ChatPerson | { problem: string }> {
  const problem = accessProblem(row);
  if (problem || !row.user_id || !isRole(row.role)) return { problem: problem ?? "Роль сотрудника не распознана." };
  const actor: ActingUser = {
    userId: row.user_id,
    login: row.login ?? row.employee_name,
    companyId: row.company_id,
    role: row.role,
    fullName: row.full_name ?? row.employee_name,
  };
  return {
    linkId: row.link_id,
    companyId: row.company_id,
    companyName: row.company_name,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    warehouseId: row.warehouse_id,
    roleLabel: ROLE_LABELS[row.role],
    actor,
    permissions: await loadPermissions(row.company_id, row.role),
    notify: {
      low_stock: row.notify_low_stock,
      orders: row.notify_orders,
      cash_shortage: row.notify_cash_shortage,
      day_summary: row.notify_day_summary,
    },
  };
}

/** The person of a chat, or why the chat cannot be served. */
export async function chatPerson(chatId: number, runner: Runner = getPool()): Promise<ChatPerson | { problem: string }> {
  const result = await runner.query<PersonRow>(`${PERSON_SELECT} where l.chat_id = $1`, [chatId]);
  const row = result.rows[0];
  if (!row) return { problem: "not_linked" };
  return toPerson(row);
}

/** How many working employees have the bot connected (for the list of settings). */
export async function linkedEmployeesCount(companyId: string, runner: Runner = getPool()): Promise<number> {
  const result = await runner.query<{ count: number }>(
    `select count(*)::int as count
     from telegram_links l
     join employees e on e.id = l.employee_id and e.company_id = l.company_id
     where l.company_id = $1 and e.fired_on is null`,
    [companyId],
  );
  return result.rows[0]?.count ?? 0;
}

/** Every chat of a company that may get a notice, with its person; closed access is left out. */
export async function companyChats(companyId: string, notice: NoticeKey, runner: Runner = getPool()) {
  const result = await runner.query<PersonRow & { chat_id: string }>(
    `${PERSON_SELECT.replace("select l.id as link_id", "select l.chat_id, l.id as link_id")}
     where l.company_id = $1 and l.${NOTICE_COLUMNS[notice]}`,
    [companyId],
  );
  const chats: Array<ChatPerson & { chatId: number }> = [];
  for (const row of result.rows) {
    const person = await toPerson(row);
    if ("problem" in person || !noticeAllowed(person, notice)) continue;
    chats.push({ ...person, chatId: Number(row.chat_id) });
  }
  return chats;
}

export type TelegramChat = { id: number; userId: number; username: string | null; firstName: string | null };

/**
 * /start <code>: ties the chat to the employee of the link. The link works once and for 48 hours;
 * a chat tied to someone else, or the employee's older chat, is moved to this one.
 */
export async function linkChat(client: PoolClient, code: string, chat: TelegramChat): Promise<ChatPerson | { problem: string }> {
  const found = await client.query<{ id: string; company_id: string; employee_id: string; expires_at: string; used_at: string | null; revoked_at: string | null; expired: boolean }>(
    `select id, company_id, employee_id, expires_at, used_at, revoked_at, expires_at <= now() as expired
     from telegram_link_codes where code_hash = $1 for update`,
    [hashLinkCode(code)],
  );
  const row = found.rows[0];
  if (!row) return { problem: "Ссылка не найдена. Попросите руководителя создать новую в карточке сотрудника." };
  if (row.used_at) return { problem: "Эта ссылка уже использована. Нужна новая — из карточки сотрудника." };
  if (row.revoked_at) return { problem: "Ссылку заменили новой. Откройте последнюю ссылку из карточки сотрудника." };
  if (row.expired) return { problem: "Ссылка истекла (она работает 48 часов). Попросите новую." };

  const employee = await client.query<{ user_id: string | null; role: string | null; disabled_at: string | null; fired_on: string | null }>(
    `select e.user_id, pr.role, pr.disabled_at, e.fired_on
     from employees e left join profiles pr on pr.company_id = e.company_id and pr.user_id = e.user_id
     where e.company_id = $1 and e.id = $2`,
    [row.company_id, row.employee_id],
  );
  const problem = employee.rows[0] ? accessProblem(employee.rows[0]) : "Сотрудник не найден.";
  if (problem) return { problem };
  const role = employee.rows[0].role;
  const rights = { permissions: isRole(role) ? await loadPermissions(row.company_id, role) : [] };
  const notify = defaultNotices(rights);

  await client.query("update telegram_link_codes set used_at = now() where id = $1", [row.id]);
  // The chat belonged to someone else, or this employee had another chat: one link per both.
  await client.query("delete from telegram_links where chat_id = $1 or (company_id = $2 and employee_id = $3)", [
    chat.id,
    row.company_id,
    row.employee_id,
  ]);
  await client.query(
    `insert into telegram_links (company_id, employee_id, chat_id, telegram_user_id, username, first_name,
                                 notify_low_stock, notify_orders, notify_cash_shortage, notify_day_summary)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      row.company_id,
      row.employee_id,
      chat.id,
      chat.userId,
      chat.username?.slice(0, 64) ?? null,
      chat.firstName?.slice(0, 128) ?? null,
      notify.low_stock && noticeAllowed(rights, "low_stock"),
      notify.orders && noticeAllowed(rights, "orders"),
      notify.cash_shortage && noticeAllowed(rights, "cash_shortage"),
      notify.day_summary && noticeAllowed(rights, "day_summary"),
    ],
  );
  const person = await chatPerson(chat.id, client);
  if ("problem" in person) return person;
  await recordAudit(
    person.actor,
    {
      action: "employee.telegram_link",
      entityType: "employee",
      entityId: person.employeeId,
      summary: `Подключён Telegram-бот: ${person.employeeName}${chat.username ? ` (@${chat.username})` : ""}`,
      details: { username: chat.username, notify: person.notify },
    },
    client,
  );
  return person;
}
