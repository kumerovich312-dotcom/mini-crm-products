"use server";

// «Касса», «Операции», смены и «Итоги месяца». Every function is a public entry point: it checks the
// rights, validates the input and runs in runAction(). Balances move only by operations (migration 0016).

import type { PoolClient } from "pg";

import { APP_TIME_ZONE, todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import {
  actorName,
  cleanDate,
  cleanText,
  isUuid,
  moneyAccess,
  moneyRights,
  parseAmount,
  parseCounted,
  requireDesk,
  requireMoneyContext,
  requireUuid,
  sum,
  worksAtDesk,
  type MoneyAccess,
} from "@/modules/money/access";
import {
  OPERATIONS_PAGE_SIZE,
  exportOperations,
  insertOperation,
  listOperations,
  placeLabel,
  readOperation,
  recentOperations,
  requireBalance,
  type OperationScope,
} from "@/modules/money/operations";
import { listDesks, placeAccount, placeSummaries, todayTotals } from "@/modules/money/places";
import { buildForm, debtSummary, deskPlace, lockAccount, placeOf, pointShift, shiftOf, type Place } from "@/modules/money/posting";
import { monthReport, reportMonths } from "@/modules/money/report";
import { cashMethodId, listMethods, listMoneyCategories, systemCategoryId } from "@/modules/money/settings";
import { readOpenShift, shiftSummary } from "@/modules/money/shifts";
import {
  OPERATION_KIND_LABELS,
  PLACE_LABELS,
  operationNumber,
  type CashPageData,
  type MoneyPlace,
  type OperationFilters,
  type OperationInput,
  type OperationKind,
  type OperationRow,
  type OperationsPageData,
  type PayRef,
  type ReportPageData,
  type ShiftInput,
  type ShiftSummary,
} from "@/modules/money/types";
import { listWarehouses } from "@/modules/stock/warehouses";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";

const KINDS: OperationKind[] = ["in", "out", "transfer"];

const scopeOf = (context: CompanyContext, access: MoneyAccess): OperationScope => ({
  full: access.full,
  points: access.points,
  userId: context.userId,
});

async function unitOf(companyId: string) {
  return currencyLabel((await getCompany(companyId)).currency);
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export async function loadCashPage(): Promise<ActionResult<CashPageData>> {
  return runAction("Cash page load error", async () => {
    const context = await requireMoneyContext("see");
    const access = await moneyAccess(context);
    const today = todayInAppZone();
    const { companyId } = context;
    const [company, desks, places, totals, recent, form, debt] = await Promise.all([
      getCompany(companyId),
      listDesks(companyId, today, access.points),
      access.full ? placeSummaries(companyId, today) : Promise.resolve(null),
      access.full ? todayTotals(companyId, today) : Promise.resolve(null),
      recentOperations(companyId, scopeOf(context, access), 5),
      buildForm(companyId, access, today),
      access.suppliers ? debtSummary(companyId, today) : Promise.resolve(null),
    ]);
    const deskTotal = desks.reduce((total, desk) => total + desk.balance, 0);
    // Those who see all money: приход and расход of the company, without transfers; others — their cash desks.
    const todayIn = totals ? totals.income : desks.reduce((total, desk) => total + desk.todayIn, 0);
    const todayOut = totals ? totals.expense : desks.reduce((total, desk) => total + desk.todayOut, 0);
    return {
      currency: company.currency,
      today,
      rights: moneyRights(access),
      desks,
      places,
      total: places ? deskTotal + places.reduce((total, place) => total + place.balance, 0) : null,
      todayIn,
      todayOut,
      debt,
      recent,
      form,
    };
  });
}

type OperationsQuery = {
  kind?: string | null;
  month?: string | null;
  pay?: string | null;
  categoryId?: string | null;
  query?: string | null;
  page?: number | string | null;
};

function cleanFilters(input: OperationsQuery, today: string) {
  const kind = KINDS.includes(input.kind as OperationKind) ? (input.kind as OperationKind) : null;
  const month = input.month === "all" || (typeof input.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) ? input.month : today.slice(0, 7);
  const pay =
    typeof input.pay === "string" && /^(cash|method):/.test(input.pay) && isUuid(input.pay.replace(/^(cash|method):/, ""))
      ? (input.pay as PayRef)
      : null;
  const categoryId = isUuid(input.categoryId) ? input.categoryId : null;
  const query = (typeof input.query === "string" ? input.query.trim().replace(/\s+/g, " ") : "").slice(0, 100);
  return { kind, month, pay, categoryId, query };
}

const toFilters = (filters: ReturnType<typeof cleanFilters>): OperationFilters => ({
  ...filters,
  month: filters.month === "all" ? null : filters.month,
});

export async function loadOperationsPage(input: OperationsQuery): Promise<ActionResult<OperationsPageData>> {
  return runAction("Operations page load error", async () => {
    const context = await requireMoneyContext("see");
    const access = await moneyAccess(context);
    const today = todayInAppZone();
    const { companyId } = context;
    const filters = cleanFilters(input, today);
    const page = Math.max(1, Math.min(10000, Math.floor(Number(input.page) || 1)));
    const [company, list, warehouses, methods, categories, months, form] = await Promise.all([
      getCompany(companyId),
      listOperations(companyId, toFilters(filters), scopeOf(context, access), page),
      listWarehouses(companyId, { includeArchived: true }),
      listMethods(companyId),
      listMoneyCategories(companyId),
      reportMonths(companyId, today.slice(0, 7)),
      buildForm(companyId, access, today),
    ]);
    return {
      currency: company.currency,
      today,
      rights: moneyRights(access),
      items: list.items,
      total: list.total,
      page,
      pageSize: OPERATIONS_PAGE_SIZE,
      totals: list.totals,
      filters,
      payFilterOptions: [
        ...warehouses
          .filter((point) => worksAtDesk(access, point.id))
          .map((point) => ({ value: `cash:${point.id}` as PayRef, label: placeLabel("cash", point.name), place: "cash" as const })),
        ...methods
          .filter((method) => method.place !== "cash" && (access.full || method.place === "cashless"))
          .map((method) => ({ value: `method:${method.id}` as PayRef, label: method.name, place: method.place })),
      ],
      categoryOptions: categories.map((category) => ({ id: category.id, name: category.name, direction: category.direction })),
      months,
      form,
    };
  });
}

/** Every operation of the filter, for the Excel file the browser builds. */
export async function exportOperationRows(input: OperationsQuery): Promise<ActionResult<OperationRow[]>> {
  return runAction("Operations export error", async () => {
    const context = await requireMoneyContext("see");
    const access = await moneyAccess(context);
    const filters = cleanFilters(input, todayInAppZone());
    return exportOperations(context.companyId, toFilters(filters), scopeOf(context, access));
  });
}

export async function loadReport(month?: string | null): Promise<ActionResult<ReportPageData>> {
  return runAction("Money report load error", async () => {
    const context = await requirePermission("money.view");
    const today = todayInAppZone();
    const { companyId } = context;
    const picked = typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : today.slice(0, 7);
    const [company, months, report, debt] = await Promise.all([
      getCompany(companyId),
      reportMonths(companyId, today.slice(0, 7)),
      monthReport(companyId, picked),
      reportDebt(context, today),
    ]);
    return { currency: company.currency, today, months, report, debt };
  });
}

/** The debt to suppliers for the report: only for those who see suppliers. */
async function reportDebt(context: CompanyContext, today: string): Promise<number | null> {
  const access = await moneyAccess(context);
  if (!access.suppliers) return null;
  return (await debtSummary(context.companyId, today)).total;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

function describe(kind: OperationKind, number: number, amount: number, unit: string, where: string, category: string | null) {
  return `${OPERATION_KIND_LABELS[kind]} № ${operationNumber(number)}: ${sum(amount)} ${unit}, ${where}${category ? `, «${category}»` : ""}`;
}

export async function createOperation(input: OperationInput): Promise<ActionResult<{ id: string; number: number }>> {
  return runAction("Money operation create error", async () => {
    const context = await requireMoneyContext("work");
    const { companyId } = context;
    const kind = input?.kind;
    if (!KINDS.includes(kind)) throw new ActionError("Выберите: приход, расход или перевод.");
    const amount = parseAmount(input.amount);
    if (amount === null) throw new ActionError("Сумма: укажите число больше нуля, копейки — не больше двух знаков.");
    const opDate = cleanDate(input.opDate);
    const today = todayInAppZone();
    if (opDate > today) throw new ActionError("Дата не может быть позже сегодняшней.");
    const comment = cleanText(input.comment, "Комментарий", 500);
    const counterparty = cleanText(input.counterparty, "Кому", 200);
    const unit = await unitOf(companyId);

    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      const base = { amount, opDate, comment, createdBy: context.userId, createdByName: actorName(context) };

      if (kind === "transfer") {
        if (!access.manage) throw new ActionError("Переводы между кассами и счетами делают бухгалтер или владелец.", 403);
        const from = await placeOf(client, companyId, access, input.from, false);
        const to = await placeOf(client, companyId, access, input.to, true);
        if (from.accountId === to.accountId) throw new ActionError("Откуда и куда — одно и то же место.");
        // Both places locked in one order, so two transfers the other way round do not wait for each other forever.
        for (const accountId of [from.accountId, to.accountId].sort()) await lockAccount(client, companyId, accountId);
        await requireBalance(client, companyId, from.accountId, amount, from.label, unit);
        const shiftId =
          (from.place === "cash" ? await shiftOf(client, companyId, access, from) : null) ??
          (to.place === "cash" ? await shiftOf(client, companyId, access, to) : null);
        const created = await insertOperation(client, companyId, {
          ...base,
          kind,
          accountId: from.accountId,
          toAccountId: to.accountId,
          warehouseId: from.warehouseId ?? to.warehouseId,
          shiftId,
          counterparty,
        });
        await recordAudit(
          context,
          {
            action: "money_operation.create",
            entityType: "money_operation",
            entityId: created.id,
            summary: describe(kind, created.number, amount, unit, `${from.label} → ${to.label}`, null),
            details: { number: created.number, kind, amount, opDate, from: from.label, to: to.label, comment },
          },
          client,
        );
        return created;
      }

      const categoryId = requireUuid(input.categoryId, "Выберите статью.");
      const category = await client.query<{ name: string; direction: string; system_key: string | null; hidden: boolean }>(
        "select name, direction, system_key, hidden_at is not null as hidden from money_categories where company_id = $1 and id = $2",
        [companyId, categoryId],
      );
      const cat = category.rows[0];
      if (!cat || cat.hidden) throw new ActionError("Статья не найдена или скрыта. Выберите другую.");
      if (cat.system_key) throw new ActionError(`Статью «${cat.name}» система ставит сама. Выберите другую.`);
      if (cat.direction !== kind) {
        throw new ActionError(`«${cat.name}» — статья ${cat.direction === "in" ? "прихода" : "расхода"}. Выберите другую.`);
      }

      const pay = input.pay;
      let place: Place;
      let methodId: string;
      let methodName: string;
      let warehouseId: string | null;
      let shiftId: string | null;
      if (typeof pay === "string" && pay.startsWith("cash:") && isUuid(pay.slice(5))) {
        place = await deskPlace(client, companyId, access, pay.slice(5), kind === "in");
        await lockAccount(client, companyId, place.accountId);
        methodId = await cashMethodId(client, companyId);
        methodName = "Наличные";
        warehouseId = place.warehouseId;
        shiftId = await shiftOf(client, companyId, access, place);
      } else if (typeof pay === "string" && pay.startsWith("method:") && isUuid(pay.slice(7))) {
        const found = await client.query<{ id: string; name: string; place: MoneyPlace; income_only: boolean; hidden: boolean }>(
          "select id, name, place, income_only, hidden_at is not null as hidden from payment_methods where company_id = $1 and id = $2",
          [companyId, pay.slice(7)],
        );
        const method = found.rows[0];
        if (!method || method.hidden || method.place === "cash") throw new ActionError("Способ оплаты не найден или скрыт. Выберите другой.");
        if (method.place === "bank" && !access.manage) {
          throw new ActionError("С расчётным счётом работают бухгалтер или владелец.", 403);
        }
        if (kind === "out" && method.income_only) throw new ActionError(`«${method.name}» — только для прихода.`);
        if (kind === "out" && !access.manage) {
          throw new ActionError("На кассе можно принимать безналичные оплаты, а платить — только наличными из кассы.", 403);
        }
        const account = await placeAccount(client, companyId, method.place === "bank" ? "bank" : "cashless");
        await lockAccount(client, companyId, account.id);
        place = {
          accountId: account.id,
          place: method.place,
          warehouseId: null,
          pointName: null,
          label: PLACE_LABELS[method.place],
          shiftsEnabled: false,
        };
        methodId = method.id;
        methodName = method.name;
        // Card and MKassa at a point: the seller's point, and its shift.
        warehouseId = access.ownPoint?.warehouseId ?? null;
        shiftId = method.place === "cashless" ? await pointShift(client, companyId, access, warehouseId) : null;
      } else {
        throw new ActionError("Выберите способ оплаты.");
      }

      if (kind === "out") await requireBalance(client, companyId, place.accountId, amount, place.label, unit);
      const created = await insertOperation(client, companyId, {
        ...base,
        kind,
        accountId: place.accountId,
        methodId,
        categoryId,
        warehouseId,
        shiftId,
        counterparty,
      });
      const where = place.place === "cash" ? place.label : `${methodName} (${PLACE_LABELS[place.place].toLowerCase()})`;
      await recordAudit(
        context,
        {
          action: "money_operation.create",
          entityType: "money_operation",
          entityId: created.id,
          summary: describe(kind, created.number, amount, unit, where, cat.name),
          details: { number: created.number, kind, amount, opDate, place: place.label, method: methodName, category: cat.name, counterparty, comment },
        },
        client,
      );
      return created;
    });
  });
}

/** Cancels an operation by a reverse row: the history stays, the money goes back. */
export async function cancelOperation(id: string, reason?: string | null): Promise<ActionResult<{ number: number }>> {
  return runAction("Money operation cancel error", async () => {
    const context = await requirePermission("money.cancel");
    const { companyId } = context;
    const operationId = requireUuid(id, "Операция не найдена.");
    const why = cleanText(reason, "Причина", 300);
    const unit = await unitOf(companyId);
    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      const op = await readOperation(client, companyId, operationId, true);
      if (!op) throw new ActionError("Операция не найдена.", 404);
      const number = operationNumber(op.number);
      if (op.reverses_id) throw new ActionError(`Строка № ${number} сама отменяет операцию — её не отменяют.`);
      if (op.cancelled) throw new ActionError(`Операция № ${number} уже отменена.`);

      const accounts = await client.query<{ id: string; kind: MoneyPlace; warehouse_id: string | null; name: string | null; shifts_enabled: boolean }>(
        `select a.id, a.kind, a.warehouse_id, w.name, a.shifts_enabled
         from money_accounts a
         left join warehouses w on w.id = a.warehouse_id and w.company_id = a.company_id
         where a.company_id = $1 and a.id = any($2::uuid[])`,
        [companyId, [op.account_id, op.to_account_id].filter(Boolean)],
      );
      const byId = new Map(accounts.rows.map((row) => [row.id, row]));
      for (const accountId of [op.account_id, op.to_account_id].filter((value): value is string => Boolean(value)).sort()) {
        await lockAccount(client, companyId, accountId);
      }
      // Money that came in goes back out: the place must still hold it.
      const takenFrom = op.kind === "in" ? op.account_id : op.kind === "transfer" ? op.to_account_id : null;
      if (takenFrom) {
        const account = byId.get(takenFrom)!;
        await requireBalance(client, companyId, takenFrom, op.amount, placeLabel(account.kind, account.name), unit);
      }
      // The reverse row goes to the shift open now at the desk it touches.
      let shiftId: string | null = null;
      for (const accountId of [op.account_id, op.to_account_id]) {
        const account = accountId ? byId.get(accountId) : null;
        if (account?.kind === "cash") {
          shiftId = (await readOpenShift(client, companyId, account.id))?.id ?? null;
          if (shiftId) break;
        }
      }
      if (!shiftId && op.warehouse_id) shiftId = await pointShift(client, companyId, { ...access, manage: true }, op.warehouse_id);

      const created = await insertOperation(client, companyId, {
        kind: op.kind,
        amount: op.amount,
        opDate: op.op_date,
        accountId: op.account_id,
        toAccountId: op.to_account_id,
        methodId: op.method_id,
        categoryId: op.category_id,
        warehouseId: op.warehouse_id,
        shiftId,
        supplierId: op.supplier_id,
        employeeId: op.employee_id,
        counterparty: op.counterparty,
        documentId: op.document_id,
        reversesId: op.id,
        comment: why ?? `Отмена операции № ${number}`,
        createdBy: context.userId,
        createdByName: actorName(context),
      });
      await recordAudit(
        context,
        {
          action: "money_operation.cancel",
          entityType: "money_operation",
          entityId: op.id,
          summary: `Отменена операция № ${number} (${OPERATION_KIND_LABELS[op.kind].toLowerCase()}, ${sum(op.amount)} ${unit}) строкой № ${operationNumber(created.number)}`,
          details: { number: op.number, reverseNumber: created.number, kind: op.kind, amount: op.amount, reason: why },
        },
        client,
      );
      return { number: created.number };
    });
  });
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

/** What the open and close dialogs show for the cash desk of a point. */
export async function loadShiftSummary(warehouseId: string): Promise<ActionResult<ShiftSummary>> {
  return runAction("Shift summary load error", async () => {
    const context = await requirePermission("money.cash");
    const id = requireUuid(warehouseId, "Точка не найдена.");
    const access = await moneyAccess(context);
    const pool = getPool();
    const found = await pool.query<{ name: string; account_id: string | null; balance: string | null }>(
      `select w.name, a.id as account_id, a.balance
       from warehouses w
       left join money_accounts a on a.company_id = w.company_id and a.kind = 'cash' and a.warehouse_id = w.id
       where w.company_id = $1 and w.id = $2`,
      [context.companyId, id],
    );
    const point = found.rows[0];
    if (!point) throw new ActionError("Точка не найдена.", 404);
    requireDesk(access, id, point.name);
    const shift = point.account_id ? await readOpenShift(pool, context.companyId, point.account_id) : null;
    return shiftSummary(pool, context.companyId, { accountId: point.account_id, warehouseName: point.name, balance: Number(point.balance ?? 0) }, shift);
  });
}

/** A difference between the books and the counted cash: «Излишек кассы» or «Недостача кассы». */
async function recordDifference(
  client: PoolClient,
  context: CompanyContext,
  desk: Place,
  difference: number,
  opDate: string,
  shiftId: string | null,
  comment: string,
) {
  const kind = difference > 0 ? "in" : "out";
  return insertOperation(client, context.companyId, {
    kind,
    amount: Math.round(Math.abs(difference) * 100) / 100,
    opDate,
    accountId: desk.accountId,
    methodId: await cashMethodId(client, context.companyId),
    categoryId: await systemCategoryId(client, context.companyId, kind === "in" ? "cash_surplus" : "cash_shortage"),
    warehouseId: desk.warehouseId,
    shiftId,
    comment,
    createdBy: context.userId,
    createdByName: actorName(context),
  });
}

export async function openShift(input: ShiftInput): Promise<ActionResult<{ shiftId: string }>> {
  return runAction("Shift open error", async () => {
    const context = await requirePermission("money.cash");
    const { companyId } = context;
    const warehouseId = requireUuid(input?.warehouseId, "Точка не найдена.");
    const counted = parseCounted(input.counted);
    if (counted === null) throw new ActionError("Сколько в кассе: укажите сумму, можно 0.");
    const comment = cleanText(input.comment, "Комментарий", 500);
    const unit = await unitOf(companyId);
    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      const desk = await deskPlace(client, companyId, access, warehouseId, true);
      const locked = await client.query<{ balance: string }>(
        "select balance from money_accounts where company_id = $1 and id = $2 for update",
        [companyId, desk.accountId],
      );
      if (await readOpenShift(client, companyId, desk.accountId)) throw new ActionError(`Смена на кассе «${desk.pointName}» уже открыта.`);
      const expected = Number(locked.rows[0].balance);
      const difference = Math.round((counted - expected) * 100) / 100;
      const actor = actorName(context);
      if (difference !== 0) {
        await recordDifference(client, context, desk, difference, todayInAppZone(), null, comment ?? `Пересчёт при открытии смены · ${actor}`);
      }
      const shift = await client.query<{ id: string }>(
        `insert into cash_shifts (company_id, account_id, opened_by, opened_by_name, opening_expected, opening_counted)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [companyId, desk.accountId, context.userId, actor, expected, counted],
      );
      await recordAudit(
        context,
        {
          action: "cash_shift.open",
          entityType: "cash_shift",
          entityId: shift.rows[0].id,
          summary:
            `Открыта смена на кассе «${desk.pointName}»: в кассе ${sum(counted)} ${unit}` +
            (difference !== 0 ? `, ${difference > 0 ? "излишек" : "недостача"} ${sum(Math.abs(difference))} ${unit}` : ""),
          details: { point: desk.pointName, expected, counted, difference, comment },
        },
        client,
      );
      return { shiftId: shift.rows[0].id };
    });
  });
}

export async function closeShift(input: ShiftInput): Promise<ActionResult<{ difference: number }>> {
  return runAction("Shift close error", async () => {
    const context = await requirePermission("money.cash");
    const { companyId } = context;
    const warehouseId = requireUuid(input?.warehouseId, "Точка не найдена.");
    const counted = parseCounted(input.counted);
    if (counted === null) throw new ActionError("Фактически в кассе: укажите сумму, можно 0.");
    const comment = cleanText(input.comment, "Причина", 500);
    const unit = await unitOf(companyId);
    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      const desk = await deskPlace(client, companyId, access, warehouseId, false);
      const locked = await client.query<{ balance: string }>(
        "select balance from money_accounts where company_id = $1 and id = $2 for update",
        [companyId, desk.accountId],
      );
      const shift = await readOpenShift(client, companyId, desk.accountId, true);
      if (!shift) throw new ActionError(`Смена на кассе «${desk.pointName}» уже закрыта.`);
      const expected = Number(locked.rows[0].balance);
      const difference = Math.round((counted - expected) * 100) / 100;
      const actor = actorName(context);
      if (difference !== 0) {
        const opened = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: APP_TIME_ZONE }).format(new Date(shift.openedAt));
        await recordDifference(
          client,
          context,
          desk,
          difference,
          todayInAppZone(),
          shift.id,
          [`Смена ${opened} · ${shift.openedByName}`, comment].filter(Boolean).join(" · ").slice(0, 500),
        );
      }
      await client.query(
        `update cash_shifts
         set closed_at = now(), closed_by = $3, closed_by_name = $4, closing_expected = $5, closing_counted = $6, comment = $7
         where company_id = $1 and id = $2`,
        [companyId, shift.id, context.userId, actor, expected, counted, comment],
      );
      await recordAudit(
        context,
        {
          action: "cash_shift.close",
          entityType: "cash_shift",
          entityId: shift.id,
          summary:
            `Закрыта смена на кассе «${desk.pointName}»: в кассе ${sum(counted)} ${unit}` +
            (difference !== 0 ? `, ${difference > 0 ? "излишек" : "недостача"} ${sum(Math.abs(difference))} ${unit}` : ", без расхождений"),
          details: { point: desk.pointName, openedBy: shift.openedByName, expected, counted, difference, comment },
        },
        client,
      );
      return { difference };
    });
  });
}
