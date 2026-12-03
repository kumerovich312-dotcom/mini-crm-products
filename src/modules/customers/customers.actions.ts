"use server";

// «Клиенты»: the list, the card, contacts, tasks and the note. Every function is a public entry point:
// it checks the rights, validates the input and runs in runAction().

import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { getCompany } from "@/modules/catalog/queries";
import {
  companyPeople,
  customerHistory,
  customerHit,
  listCustomers,
  readCustomer,
  searchCustomers,
} from "@/modules/customers/customers";
import {
  CUSTOMER_SOURCES,
  CUSTOMER_SOURCE_LABELS,
  type CustomerCard,
  type CustomerFilter,
  type CustomerHit,
  type CustomerInput,
  type CustomerSource,
  type CustomersPageData,
} from "@/modules/customers/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 50;
const FILTERS: CustomerFilter[] = ["all", "debt", "vip", "tasks"];

function requireId(value: unknown, message = "Клиент не найден."): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError(message, 404);
  return value;
}

function text(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (cleaned.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return cleaned;
}

function dateValue(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ActionError(`${label}: укажите дату.`);
  }
  return value;
}

const actorName = (context: CompanyContext) => context.fullName?.trim() || context.login;

/** The list and the card open for those who see customers; a manager of orders picks them too. */
async function requireCustomers(): Promise<CompanyContext> {
  const context = await requireCompany();
  if (!has(context, "customers.view") && !has(context, "orders.manage")) throw new ActionError("Недостаточно прав для этого действия.", 403);
  return context;
}

export async function loadCustomersPage(input: { query?: string; filter?: string; page?: number }): Promise<ActionResult<CustomersPageData>> {
  return runAction("Customers page load error", async () => {
    const context = await requireCustomers();
    const filter = FILTERS.includes(input?.filter as CustomerFilter) ? (input.filter as CustomerFilter) : "all";
    const page = Math.max(1, Math.min(10_000, Math.floor(Number(input?.page) || 1)));
    const query = typeof input?.query === "string" ? input.query.slice(0, 100) : "";
    const [list, company] = await Promise.all([
      listCustomers(context.companyId, { query, filter, page, pageSize: PAGE_SIZE }),
      getCompany(context.companyId),
    ]);
    return {
      ...list,
      page,
      pageSize: PAGE_SIZE,
      unit: currencyLabel(company.currency),
      rights: { manage: has(context, "customers.manage"), orders: has(context, "orders.view") },
    };
  });
}

export async function loadCustomerCard(id: string): Promise<ActionResult<CustomerCard>> {
  return runAction("Customer card load error", async () => {
    const context = await requireCustomers();
    const customerId = requireId(id);
    const [customer, company] = await Promise.all([readCustomer(getPool(), context.companyId, customerId), getCompany(context.companyId)]);
    if (!customer) throw new ActionError("Клиент не найден.", 404);
    const [history, managers] = await Promise.all([customerHistory(context.companyId, customerId), companyPeople(context.companyId)]);
    return {
      ...customer,
      ...history,
      managers,
      unit: currencyLabel(company.currency),
      today: todayInAppZone(),
      rights: {
        manage: has(context, "customers.manage") && !customer.isRetail,
        orders: has(context, "orders.view"),
        createOrder: has(context, "orders.manage"),
      },
    };
  });
}

/** Customers for a picker (new order, filters): by name or phone. */
export async function findCustomers(query: string): Promise<ActionResult<CustomerHit[]>> {
  return runAction("Customer search error", async () => {
    const context = await requireCustomers();
    return searchCustomers(context.companyId, typeof query === "string" ? query : "", 8);
  });
}

export async function loadCustomerHit(id: string): Promise<ActionResult<CustomerHit>> {
  return runAction("Customer hit load error", async () => {
    const context = await requireCustomers();
    const hit = await customerHit(getPool(), context.companyId, requireId(id));
    if (!hit) throw new ActionError("Клиент не найден.", 404);
    return hit;
  });
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

function cleanCustomer(input: CustomerInput) {
  const name = text(input?.name, "Имя", 120);
  if (!name) throw new ActionError("Укажите имя клиента.");
  const phoneText = text(input.phone, "Телефон", 40);
  const phone = phoneText ? normalizePhone(phoneText) : null;
  if (phoneText && !phone) throw new ActionError("Телефон: например 0555 123 456 или +996 555 123 456.");
  const instagram = text(input.instagram, "Instagram", 60)?.replace(/^@/, "") ?? null;
  const telegram = text(input.telegram, "Telegram", 60)?.replace(/^@/, "") ?? null;
  const birthday = dateValue(input.birthday, "День рождения");
  const source = input.source && CUSTOMER_SOURCES.includes(input.source as CustomerSource) ? (input.source as CustomerSource) : null;
  const managerId = input.managerId ? requireId(input.managerId, "Менеджер не найден.") : null;
  if (!Array.isArray(input.addresses ?? [])) throw new ActionError("Адреса: некорректное значение.");
  const addresses = (input.addresses ?? [])
    .map((row, index) => ({
      address: text(row?.address, `Адрес ${index + 1}`, 300),
      label: text(row?.label, `Подпись адреса ${index + 1}`, 40),
    }))
    .filter((row): row is { address: string; label: string | null } => Boolean(row.address));
  if (addresses.length > 10) throw new ActionError("Не больше 10 адресов у клиента.");
  return { name, phone, instagram, telegram, birthday, vip: input.vip === true, source, managerId, addresses };
}

export async function saveCustomer(input: CustomerInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Customer save error", async () => {
    const context = await requirePermission("customers.manage");
    const { companyId } = context;
    const id = input?.id ? requireId(input.id) : null;
    const clean = cleanCustomer(input);
    return withTransaction(async (client) => {
      if (clean.managerId) {
        const found = await client.query("select 1 from profiles where company_id = $1 and user_id = $2", [companyId, clean.managerId]);
        if (!found.rows[0]) throw new ActionError("Менеджер не найден.");
      }
      if (clean.phone) {
        const taken = await client.query<{ id: string; name: string }>(
          "select id, name from customers where company_id = $1 and phone = $2 and id is distinct from $3",
          [companyId, clean.phone, id],
        );
        if (taken.rows[0]) throw new ActionError(`Телефон ${formatPhone(clean.phone)} уже у клиента «${taken.rows[0].name}».`);
      }

      let customerId: string;
      if (id) {
        const before = await readCustomer(client, companyId, id, true);
        if (!before) throw new ActionError("Клиент не найден.", 404);
        if (before.isRetail) throw new ActionError("«Розничный покупатель» — системная карточка, её не меняют.");
        await client.query(
          `update customers
           set name = $3, phone = $4, instagram = $5, telegram = $6, birthday = $7, vip = $8, source = $9, manager_id = $10
           where company_id = $1 and id = $2`,
          [companyId, id, clean.name, clean.phone, clean.instagram, clean.telegram, clean.birthday, clean.vip, clean.source, clean.managerId],
        );
        customerId = id;
        const changes = diffFields(
          {
            name: before.name,
            phone: before.phone,
            instagram: before.instagram,
            telegram: before.telegram,
            birthday: before.birthday,
            vip: before.vip,
            source: before.source,
            managerId: before.managerId,
          },
          {
            name: clean.name,
            phone: clean.phone,
            instagram: clean.instagram,
            telegram: clean.telegram,
            birthday: clean.birthday,
            vip: clean.vip,
            source: clean.source,
            managerId: clean.managerId,
          },
        );
        if (Object.keys(changes).length > 0) {
          await recordAudit(
            context,
            { action: "customer.update", entityType: "customer", entityId: id, summary: `Изменён клиент «${clean.name}»`, details: { changes } },
            client,
          );
        }
      } else {
        const created = await client.query<{ id: string }>(
          `insert into customers (company_id, name, phone, instagram, telegram, birthday, vip, source, manager_id, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           returning id`,
          [companyId, clean.name, clean.phone, clean.instagram, clean.telegram, clean.birthday, clean.vip, clean.source, clean.managerId, context.userId],
        );
        customerId = created.rows[0].id;
        await recordAudit(
          context,
          {
            action: "customer.create",
            entityType: "customer",
            entityId: customerId,
            summary: `Новый клиент «${clean.name}»${clean.phone ? `, ${formatPhone(clean.phone)}` : ""}`,
            details: { phone: clean.phone, source: clean.source ? CUSTOMER_SOURCE_LABELS[clean.source] : null },
          },
          client,
        );
      }

      await client.query("delete from customer_addresses where company_id = $1 and customer_id = $2", [companyId, customerId]);
      if (clean.addresses.length > 0) {
        await client.query(
          `insert into customer_addresses (company_id, customer_id, address, label, sort_order)
           select $1, $2, a.address, a.label, a.position
           from unnest($3::text[], $4::text[]) with ordinality as a(address, label, position)`,
          [companyId, customerId, clean.addresses.map((row) => row.address), clean.addresses.map((row) => row.label)],
        );
      }
      return { id: customerId };
    });
  });
}

export async function saveCustomerNote(id: string, note: string): Promise<ActionResult<null>> {
  return runAction("Customer note save error", async () => {
    const context = await requirePermission("customers.manage");
    const customerId = requireId(id);
    const value = typeof note === "string" ? note.trim().slice(0, 2000) || null : null;
    await withTransaction(async (client) => {
      const before = await readCustomer(client, context.companyId, customerId, true);
      if (!before) throw new ActionError("Клиент не найден.", 404);
      if (before.isRetail) throw new ActionError("«Розничный покупатель» — системная карточка, её не меняют.");
      await client.query("update customers set note = $3 where company_id = $1 and id = $2", [context.companyId, customerId, value]);
    });
    return null;
  });
}

export async function addCustomerTask(input: { customerId: string; text: string; dueOn?: string | null }): Promise<ActionResult<null>> {
  return runAction("Customer task add error", async () => {
    const context = await requirePermission("customers.manage");
    const customerId = requireId(input?.customerId);
    const body = text(input.text, "Задача", 300);
    if (!body) throw new ActionError("Напишите, что сделать.");
    const dueOn = dateValue(input.dueOn, "Срок");
    await withTransaction(async (client) => {
      const customer = await readCustomer(client, context.companyId, customerId);
      if (!customer) throw new ActionError("Клиент не найден.", 404);
      if (customer.isRetail) throw new ActionError("У «Розничного покупателя» задач не ведут.");
      await client.query(
        `insert into customer_tasks (company_id, customer_id, text, due_on, assignee_id, assignee_name, created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $5, $6)`,
        [context.companyId, customerId, body, dueOn, context.userId, actorName(context)],
      );
    });
    return null;
  });
}

export async function setCustomerTaskDone(taskId: string, done: boolean): Promise<ActionResult<null>> {
  return runAction("Customer task update error", async () => {
    const context = await requirePermission("customers.manage");
    const id = requireId(taskId, "Задача не найдена.");
    const result = await getPool().query(
      `update customer_tasks set done_at = case when $3 then now() end, done_by_name = case when $3 then $4 end
       where company_id = $1 and id = $2`,
      [context.companyId, id, done === true, actorName(context)],
    );
    if (result.rowCount === 0) throw new ActionError("Задача не найдена.", 404);
    return null;
  });
}

export async function deleteCustomerTask(taskId: string): Promise<ActionResult<null>> {
  return runAction("Customer task delete error", async () => {
    const context = await requirePermission("customers.manage");
    const id = requireId(taskId, "Задача не найдена.");
    const result = await getPool().query("delete from customer_tasks where company_id = $1 and id = $2", [context.companyId, id]);
    if (result.rowCount === 0) throw new ActionError("Задача не найдена.", 404);
    return null;
  });
}

