// Money for the payroll module: salary payouts as «расход» operations, and what payroll reads from money —
// revenue by day, the cash shifts employees opened and their shortages, whether a payout was cancelled.
// No "use server": the payroll actions call these.

import type { Pool, PoolClient } from "pg";

import { APP_TIME_ZONE } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { isUuid, moneyAccess } from "@/modules/money/access";
import { insertOperation, placeLabel, requireBalance } from "@/modules/money/operations";
import { placeAccount } from "@/modules/money/places";
import { buildForm, deskPlace, lockAccount, shiftOf, type Place } from "@/modules/money/posting";
import { cashMethodId, systemCategoryId } from "@/modules/money/settings";
import { PLACE_LABELS, type MoneyPlace, type PayOption, type PayRef } from "@/modules/money/types";
import { ActionError, type CompanyContext } from "@/server/context";

type Runner = Pool | PoolClient;

/** Where salary can be paid from: every cash desk and every method that pays out, balances shown. */
export async function salaryPayOptions(context: CompanyContext, today: string): Promise<{ options: PayOption[]; defaultPay: PayRef | null }> {
  const access = await moneyAccess(context);
  // Paying salary is its own right: from any place, like paying a supplier.
  const form = await buildForm(context.companyId, { ...access, manage: true, full: true }, today);
  const options = form.payOptions.filter((option) => !option.incomeOnly);
  const fallback = options.find((option) => option.place === "cash") ?? options[0];
  const preferred = options.find((option) => option.value === form.defaultPay) ?? fallback;
  return { options, defaultPay: preferred?.value ?? null };
}

export type SalaryPayout = { employeeId: string; employeeName: string; amount: number; comment: string };

/**
 * Writes one «расход» with the category «Зарплата» per employee, all from one place.
 * The place must hold the whole sum. Returns the operations in the order given.
 */
export async function writeSalaryPayouts(
  client: PoolClient,
  context: CompanyContext,
  input: { pay: unknown; opDate: string; unit: string; items: SalaryPayout[] },
): Promise<{ where: string; operations: Array<{ id: string; number: number }> }> {
  const { companyId } = context;
  const access = await moneyAccess(context, client);
  const pay = input.pay;
  let place: Place;
  let methodId: string;
  let methodName: string;
  let shiftId: string | null = null;
  if (typeof pay === "string" && pay.startsWith("cash:") && isUuid(pay.slice(5))) {
    place = await deskPlace(client, companyId, { ...access, points: null }, pay.slice(5), false);
    await lockAccount(client, companyId, place.accountId);
    methodId = await cashMethodId(client, companyId);
    methodName = "Наличные";
    shiftId = await shiftOf(client, companyId, { ...access, manage: true }, place);
  } else if (typeof pay === "string" && pay.startsWith("method:") && isUuid(pay.slice(7))) {
    const found = await client.query<{ id: string; name: string; place: MoneyPlace; income_only: boolean; hidden: boolean }>(
      "select id, name, place, income_only, hidden_at is not null as hidden from payment_methods where company_id = $1 and id = $2",
      [companyId, pay.slice(7)],
    );
    const method = found.rows[0];
    if (!method || method.hidden || method.place === "cash") throw new ActionError("Способ оплаты не найден или скрыт. Выберите другой.");
    if (method.income_only) throw new ActionError(`«${method.name}» — только для прихода.`);
    const account = await placeAccount(client, companyId, method.place === "bank" ? "bank" : "cashless");
    await lockAccount(client, companyId, account.id);
    place = { accountId: account.id, place: method.place, warehouseId: null, pointName: null, label: PLACE_LABELS[method.place], shiftsEnabled: false };
    methodId = method.id;
    methodName = method.name;
  } else {
    throw new ActionError("Выберите, откуда платите.");
  }

  const total = input.items.reduce((acc, item) => acc + item.amount, 0);
  await requireBalance(client, companyId, place.accountId, Math.round(total * 100) / 100, placeLabel(place.place, place.pointName), input.unit);
  const categoryId = await systemCategoryId(client, companyId, "salary");
  const operations: Array<{ id: string; number: number }> = [];
  for (const item of input.items) {
    operations.push(
      await insertOperation(client, companyId, {
        kind: "out",
        amount: item.amount,
        opDate: input.opDate,
        accountId: place.accountId,
        methodId,
        categoryId,
        warehouseId: place.warehouseId,
        shiftId,
        employeeId: item.employeeId,
        counterparty: item.employeeName,
        comment: item.comment,
        createdBy: context.userId,
        createdByName: context.fullName?.trim() || context.login,
      }),
    );
  }
  const where = place.place === "cash" ? placeLabel("cash", place.pointName) : `${methodName} (${PLACE_LABELS[place.place].toLowerCase()})`;
  return { where, operations };
}

/** Numbers of the operations and whether each was cancelled. */
export async function operationStates(
  runner: Runner,
  companyId: string,
  ids: string[],
): Promise<Map<string, { number: number; opDate: string; cancelled: boolean; where: string }>> {
  if (ids.length === 0) return new Map();
  const result = await runner.query<{ id: string; number: number; op_date: string; cancelled: boolean; kind: MoneyPlace; point: string | null; method: string | null }>(
    `select o.id, o.number, to_char(o.op_date, 'YYYY-MM-DD') as op_date,
            exists (select 1 from money_operations r where r.company_id = o.company_id and r.reverses_id = o.id) as cancelled,
            a.kind, w.name as point, pm.name as method
     from money_operations o
     join money_accounts a on a.company_id = o.company_id and a.id = o.account_id
     left join warehouses w on w.company_id = a.company_id and w.id = a.warehouse_id
     left join payment_methods pm on pm.company_id = o.company_id and pm.id = o.method_id
     where o.company_id = $1 and o.id = any($2::uuid[])`,
    [companyId, ids],
  );
  return new Map(
    result.rows.map((row) => [
      row.id,
      {
        number: row.number,
        opDate: row.op_date,
        cancelled: row.cancelled,
        where: row.kind === "cash" ? placeLabel("cash", row.point) : (row.method ?? PLACE_LABELS[row.kind]),
      },
    ]),
  );
}

/** Income of these categories by day and point, cancelled operations taken off. */
export async function incomeByDay(
  runner: Runner,
  companyId: string,
  categoryIds: string[],
  from: string,
  to: string,
): Promise<Array<{ day: string; warehouseId: string | null; categoryId: string; amount: number }>> {
  if (categoryIds.length === 0) return [];
  const result = await runner.query<{ day: string; warehouse_id: string | null; category_id: string; amount: string }>(
    `select to_char(o.op_date, 'YYYY-MM-DD') as day, o.warehouse_id, o.category_id,
            sum(o.amount * case when o.reverses_id is null then 1 else -1 end) as amount
     from money_operations o
     where o.company_id = $1 and o.kind = 'in' and o.category_id = any($2::uuid[]) and o.op_date between $3 and $4
     group by o.op_date, o.warehouse_id, o.category_id`,
    [companyId, categoryIds, from, to],
  );
  return result.rows.map((row) => ({ day: row.day, warehouseId: row.warehouse_id, categoryId: row.category_id, amount: Number(row.amount) }));
}

/** Days on which these users opened a cash shift, with the point. */
export async function shiftDaysOf(
  runner: Runner,
  companyId: string,
  userIds: string[],
  from: string,
  to: string,
): Promise<Array<{ userId: string; day: string; warehouseId: string | null }>> {
  if (userIds.length === 0) return [];
  const result = await runner.query<{ user_id: string; day: string; warehouse_id: string | null }>(
    `select distinct s.opened_by as user_id, to_char((s.opened_at at time zone $5)::date, 'YYYY-MM-DD') as day, a.warehouse_id
     from cash_shifts s
     join money_accounts a on a.company_id = s.company_id and a.id = s.account_id
     where s.company_id = $1 and s.opened_by = any($2::uuid[])
       and (s.opened_at at time zone $5)::date between $3 and $4`,
    [companyId, userIds, from, to, APP_TIME_ZONE],
  );
  return result.rows.map((row) => ({ userId: row.user_id, day: row.day, warehouseId: row.warehouse_id }));
}

export type ShiftShortage = { shiftId: string; userId: string; day: string; pointName: string | null; amount: number; operationNumber: number };

/** Shortages found when closing shifts these users opened (not cancelled). */
export async function shortagesOf(runner: Runner, companyId: string, userIds: string[], from: string, to: string): Promise<ShiftShortage[]> {
  if (userIds.length === 0) return [];
  const result = await runner.query<{ shift_id: string; user_id: string; day: string; point: string | null; amount: string; number: number }>(
    `select s.id as shift_id, s.opened_by as user_id, to_char((s.opened_at at time zone $5)::date, 'YYYY-MM-DD') as day,
            w.name as point, o.amount, o.number
     from money_operations o
     join money_categories c on c.company_id = o.company_id and c.id = o.category_id
     join cash_shifts s on s.company_id = o.company_id and s.id = o.shift_id
     join money_accounts a on a.company_id = s.company_id and a.id = s.account_id
     left join warehouses w on w.company_id = a.company_id and w.id = a.warehouse_id
     where o.company_id = $1 and c.system_key = 'cash_shortage' and o.reverses_id is null
       and not exists (select 1 from money_operations r where r.company_id = o.company_id and r.reverses_id = o.id)
       and s.opened_by = any($2::uuid[])
       and (s.opened_at at time zone $5)::date between $3 and $4
     order by s.opened_at`,
    [companyId, userIds, from, to, APP_TIME_ZONE],
  );
  return result.rows.map((row) => ({
    shiftId: row.shift_id,
    userId: row.user_id,
    day: row.day,
    pointName: row.point,
    amount: Number(row.amount),
    operationNumber: row.number,
  }));
}

/** Income categories a percent can be counted from: the company's own and the sales category. */
export async function revenueCategories(companyId: string, runner: Runner = getPool()): Promise<Array<{ id: string; name: string; hidden: boolean }>> {
  const result = await runner.query<{ id: string; name: string; hidden: boolean }>(
    `select id, name, hidden_at is not null as hidden
     from money_categories
     where company_id = $1 and direction = 'in' and (system_key is null or system_key = 'sale')
     order by hidden_at is not null, sort_order, name`,
    [companyId],
  );
  return result.rows;
}
