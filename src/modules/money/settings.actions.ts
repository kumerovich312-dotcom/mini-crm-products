"use server";

// «Статьи и способы оплаты», смены на кассах и начальные остатки.

import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import { actorName, cleanDate, cleanText, moneyAccess, parseAmount, requireDesk, requireUuid, sum } from "@/modules/money/access";
import { insertOperation, placeLabel } from "@/modules/money/operations";
import { ensureDesk, placeAccount } from "@/modules/money/places";
import { cashMethodId, listMethods, listMoneyCategories, systemCategoryId } from "@/modules/money/settings";
import { readOpenShift } from "@/modules/money/shifts";
import {
  PLACE_LABELS,
  operationNumber,
  type CategoryInput,
  type DeskSetting,
  type MethodInput,
  type MoneyPlace,
  type MoneySettingsData,
  type OpeningInput,
} from "@/modules/money/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";

export async function loadMoneySettings(): Promise<ActionResult<MoneySettingsData>> {
  return runAction("Money settings load error", async () => {
    const { companyId } = await requirePermission("money.settings");
    const pool = getPool();
    const [methods, categories, desks, balances] = await Promise.all([
      listMethods(companyId),
      listMoneyCategories(companyId),
      pool.query<{ warehouse_id: string; name: string; archived: boolean; shifts_enabled: boolean | null; shift_open: boolean; balance: string | null }>(
        `select w.id as warehouse_id, w.name, w.archived_at is not null as archived, a.shifts_enabled,
                exists (select 1 from cash_shifts s where s.account_id = a.id and s.closed_at is null) as shift_open, a.balance
         from warehouses w
         left join money_accounts a on a.company_id = w.company_id and a.kind = 'cash' and a.warehouse_id = w.id
         where w.company_id = $1 and (w.archived_at is null or coalesce(a.balance, 0) > 0)
         order by w.archived_at is not null, w.sort_order, w.name`,
        [companyId],
      ),
      pool.query<{ kind: MoneyPlace; balance: string }>(
        "select kind, sum(balance) as balance from money_accounts where company_id = $1 group by kind",
        [companyId],
      ),
    ]);
    const totals: Record<MoneyPlace, number> = { cash: 0, cashless: 0, bank: 0 };
    for (const row of balances.rows) totals[row.kind] = Number(row.balance);
    return {
      methods,
      categories,
      desks: desks.rows.map(
        (row): DeskSetting => ({
          warehouseId: row.warehouse_id,
          warehouseName: row.name,
          archived: row.archived,
          shiftsEnabled: Boolean(row.shifts_enabled),
          shiftOpen: row.shift_open,
          balance: Number(row.balance ?? 0),
        }),
      ),
      balances: totals,
    };
  });
}

// ---------------------------------------------------------------------------
// Payment methods
// ---------------------------------------------------------------------------

export async function saveMethod(input: MethodInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Payment method save error", async () => {
    const context = await requirePermission("money.settings");
    const { companyId } = context;
    const name = cleanText(input?.name, "Название", 60);
    if (!name) throw new ActionError("Название: укажите, как платили — например, «Мбанк» или «Оптима».");
    const place = input.place;
    if (place !== "cashless" && place !== "bank") throw new ActionError("Выберите, куда ложатся деньги: безналичные или расчётный счёт.");
    const incomeOnly = Boolean(input.incomeOnly);
    return withTransaction(async (client) => {
      if (input.id) {
        const id = requireUuid(input.id, "Способ оплаты не найден.");
        const found = await client.query<{ name: string; place: MoneyPlace; income_only: boolean; for_till: boolean; used: boolean }>(
          `select name, place, income_only, for_till,
                  exists (select 1 from money_operations o where o.company_id = m.company_id and o.method_id = m.id) as used
           from payment_methods m where company_id = $1 and id = $2 for update`,
          [companyId, id],
        );
        const before = found.rows[0];
        if (!before) throw new ActionError("Способ оплаты не найден.", 404);
        if (before.place === "cash") throw new ActionError("«Наличные» — системный способ: он ведёт в кассы точек и не меняется.");
        if (before.for_till && (place !== "cashless" || incomeOnly)) {
          throw new ActionError(`«${before.name}» — им касса принимает безналичную оплату и возвращает её: он остаётся в безналичных и не бывает «только приход». Название поменять можно.`);
        }
        if (before.place !== place && before.used) {
          throw new ActionError(`Способом «${before.name}» уже платили — куда ложатся деньги, у него не меняется. Добавьте новый способ.`);
        }
        await client.query("update payment_methods set name = $3, place = $4, income_only = $5 where company_id = $1 and id = $2", [
          companyId,
          id,
          name,
          place,
          incomeOnly,
        ]);
        await recordAudit(
          context,
          {
            action: "payment_method.update",
            entityType: "payment_method",
            entityId: id,
            summary: `Изменён способ оплаты «${name}»`,
            details: {
              before: { name: before.name, place: before.place, incomeOnly: before.income_only },
              after: { name, place, incomeOnly },
            },
          },
          client,
        );
        return { id };
      }
      const created = await client.query<{ id: string }>(
        `insert into payment_methods (company_id, name, place, income_only, sort_order)
         values ($1, $2, $3, $4, coalesce((select max(sort_order) + 1 from payment_methods where company_id = $1), 1))
         returning id`,
        [companyId, name, place, incomeOnly],
      );
      await recordAudit(
        context,
        {
          action: "payment_method.create",
          entityType: "payment_method",
          entityId: created.rows[0].id,
          summary: `Новый способ оплаты «${name}» — ${PLACE_LABELS[place].toLowerCase()}${incomeOnly ? ", только приход" : ""}`,
          details: { name, place, incomeOnly },
        },
        client,
      );
      return created.rows[0];
    });
  });
}

/** Hides a method from the dialogs (old operations keep it) or brings it back. */
export async function setMethodHidden(id: string, hidden: boolean): Promise<ActionResult<null>> {
  return runAction("Payment method hide error", async () => {
    const context = await requirePermission("money.settings");
    const methodId = requireUuid(id, "Способ оплаты не найден.");
    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; place: MoneyPlace; for_till: boolean }>(
        "select name, place, for_till from payment_methods where company_id = $1 and id = $2 for update",
        [context.companyId, methodId],
      );
      const method = found.rows[0];
      if (!method) throw new ActionError("Способ оплаты не найден.", 404);
      if (method.place === "cash") throw new ActionError("«Наличные» скрыть нельзя: это путь в кассы точек.");
      if (method.for_till && hidden) throw new ActionError(`«${method.name}» скрыть нельзя: им касса принимает безналичную оплату и возвращает её.`);
      await client.query(
        `update payment_methods set hidden_at = case when $3 then coalesce(hidden_at, now()) else null end where company_id = $1 and id = $2`,
        [context.companyId, methodId, Boolean(hidden)],
      );
      await recordAudit(
        context,
        {
          action: hidden ? "payment_method.hide" : "payment_method.show",
          entityType: "payment_method",
          entityId: methodId,
          summary: `${hidden ? "Скрыт" : "Возвращён"} способ оплаты «${method.name}»`,
        },
        client,
      );
      return null;
    });
  });
}

/** A method nobody has paid with yet can go away completely. */
export async function deleteMethod(id: string): Promise<ActionResult<null>> {
  return runAction("Payment method delete error", async () => {
    const context = await requirePermission("money.settings");
    const methodId = requireUuid(id, "Способ оплаты не найден.");
    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; place: MoneyPlace; for_till: boolean; used: boolean }>(
        `select name, place, for_till, exists (select 1 from money_operations o where o.company_id = m.company_id and o.method_id = m.id) as used
         from payment_methods m where company_id = $1 and id = $2 for update`,
        [context.companyId, methodId],
      );
      const method = found.rows[0];
      if (!method) throw new ActionError("Способ оплаты не найден.", 404);
      if (method.place === "cash") throw new ActionError("«Наличные» удалить нельзя: это путь в кассы точек.");
      if (method.for_till) throw new ActionError(`«${method.name}» удалить нельзя: им касса принимает безналичную оплату и возвращает её.`);
      if (method.used) throw new ActionError(`Способом «${method.name}» уже платили — его можно только скрыть.`);
      await client.query("delete from payment_methods where company_id = $1 and id = $2", [context.companyId, methodId]);
      await recordAudit(
        context,
        { action: "payment_method.delete", entityType: "payment_method", entityId: methodId, summary: `Удалён способ оплаты «${method.name}»` },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export async function saveCategory(input: CategoryInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Money category save error", async () => {
    const context = await requirePermission("money.settings");
    const { companyId } = context;
    const name = cleanText(input?.name, "Название", 60);
    if (!name) throw new ActionError("Название: укажите, за что деньги — например, «Аренда» или «Реклама».");
    const direction = input.direction;
    if (direction !== "in" && direction !== "out") throw new ActionError("Выберите: статья прихода или расхода.");
    const label = direction === "in" ? "прихода" : "расхода";
    return withTransaction(async (client) => {
      if (input.id) {
        const id = requireUuid(input.id, "Статья не найдена.");
        const found = await client.query<{ name: string; direction: string; system_key: string | null }>(
          "select name, direction, system_key from money_categories where company_id = $1 and id = $2 for update",
          [companyId, id],
        );
        const before = found.rows[0];
        if (!before) throw new ActionError("Статья не найдена.", 404);
        if (before.system_key) throw new ActionError(`«${before.name}» система ставит сама — эту статью не меняют.`);
        if (before.direction !== direction) throw new ActionError("Статья прихода не становится статьёй расхода. Добавьте новую.");
        await client.query("update money_categories set name = $3 where company_id = $1 and id = $2", [companyId, id, name]);
        await recordAudit(
          context,
          {
            action: "money_category.update",
            entityType: "money_category",
            entityId: id,
            summary: `Статья ${label} «${before.name}» переименована в «${name}»`,
            details: { before: before.name, after: name },
          },
          client,
        );
        return { id };
      }
      const created = await client.query<{ id: string }>(
        `insert into money_categories (company_id, direction, name, sort_order)
         values ($1, $2, $3, coalesce((select max(sort_order) + 1 from money_categories where company_id = $1 and direction = $2), 1))
         returning id`,
        [companyId, direction, name],
      );
      await recordAudit(
        context,
        {
          action: "money_category.create",
          entityType: "money_category",
          entityId: created.rows[0].id,
          summary: `Новая статья ${label} «${name}»`,
          details: { name, direction },
        },
        client,
      );
      return created.rows[0];
    });
  });
}

export async function setCategoryHidden(id: string, hidden: boolean): Promise<ActionResult<null>> {
  return runAction("Money category hide error", async () => {
    const context = await requirePermission("money.settings");
    const categoryId = requireUuid(id, "Статья не найдена.");
    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; system_key: string | null }>(
        "select name, system_key from money_categories where company_id = $1 and id = $2 for update",
        [context.companyId, categoryId],
      );
      const category = found.rows[0];
      if (!category) throw new ActionError("Статья не найдена.", 404);
      if (category.system_key) throw new ActionError(`«${category.name}» система ставит сама — её не скрывают.`);
      await client.query(
        `update money_categories set hidden_at = case when $3 then coalesce(hidden_at, now()) else null end where company_id = $1 and id = $2`,
        [context.companyId, categoryId, Boolean(hidden)],
      );
      await recordAudit(
        context,
        {
          action: hidden ? "money_category.hide" : "money_category.show",
          entityType: "money_category",
          entityId: categoryId,
          summary: `${hidden ? "Скрыта" : "Возвращена"} статья «${category.name}»`,
        },
        client,
      );
      return null;
    });
  });
}

export async function deleteCategory(id: string): Promise<ActionResult<null>> {
  return runAction("Money category delete error", async () => {
    const context = await requirePermission("money.settings");
    const categoryId = requireUuid(id, "Статья не найдена.");
    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; system_key: string | null; used: boolean }>(
        `select name, system_key, exists (select 1 from money_operations o where o.company_id = c.company_id and o.category_id = c.id) as used
         from money_categories c where company_id = $1 and id = $2 for update`,
        [context.companyId, categoryId],
      );
      const category = found.rows[0];
      if (!category) throw new ActionError("Статья не найдена.", 404);
      if (category.system_key) throw new ActionError(`«${category.name}» система ставит сама — её не удаляют.`);
      if (category.used) throw new ActionError(`По статье «${category.name}» уже есть операции — её можно только скрыть.`);
      await client.query("delete from money_categories where company_id = $1 and id = $2", [context.companyId, categoryId]);
      await recordAudit(
        context,
        { action: "money_category.delete", entityType: "money_category", entityId: categoryId, summary: `Удалена статья «${category.name}»` },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Cash desks
// ---------------------------------------------------------------------------

/** A cash desk «по сменам»: those who work at it take money only in an open shift. */
export async function setDeskShifts(warehouseId: string, enabled: boolean): Promise<ActionResult<null>> {
  return runAction("Desk shifts error", async () => {
    const context = await requirePermission("money.settings");
    const { companyId } = context;
    const id = requireUuid(warehouseId, "Точка не найдена.");
    return withTransaction(async (client) => {
      const found = await client.query<{ name: string; archived: boolean }>(
        "select name, archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
        [companyId, id],
      );
      const point = found.rows[0];
      if (!point) throw new ActionError("Точка не найдена.", 404);
      if (point.archived && enabled) throw new ActionError(`Точка «${point.name}» в архиве.`);
      const desk = await ensureDesk(client, companyId, id);
      if (desk.shiftsEnabled === Boolean(enabled)) return null;
      if (!enabled && (await readOpenShift(client, companyId, desk.id))) {
        throw new ActionError(`На кассе «${point.name}» открыта смена. Сначала закройте её.`);
      }
      await client.query("update money_accounts set shifts_enabled = $3 where company_id = $1 and id = $2", [companyId, desk.id, Boolean(enabled)]);
      await recordAudit(
        context,
        {
          action: "cash_desk.shifts",
          entityType: "money_account",
          entityId: desk.id,
          summary: `Касса «${point.name}»: ${enabled ? "работа по сменам включена" : "работа без смен"}`,
          details: { point: point.name, shiftsEnabled: Boolean(enabled) },
        },
        client,
      );
      return null;
    });
  });
}

/** Money that was in a place before the system: an operation «Начальный остаток» (not income in the report). */
export async function addOpeningBalance(input: OpeningInput): Promise<ActionResult<{ number: number }>> {
  return runAction("Opening balance error", async () => {
    const context = await requirePermission("money.manage");
    const { companyId } = context;
    const amount = parseAmount(input?.amount);
    if (amount === null) throw new ActionError("Сумма: укажите число больше нуля.");
    const opDate = cleanDate(input.opDate);
    if (opDate > todayInAppZone()) throw new ActionError("Дата не может быть позже сегодняшней.");
    const unit = currencyLabel((await getCompany(companyId)).currency);
    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      let accountId: string;
      let methodId: string;
      let label: string;
      let warehouseId: string | null = null;
      let shiftId: string | null = null;
      if (typeof input.place === "string" && input.place.startsWith("cash:")) {
        warehouseId = requireUuid(input.place.slice(5), "Точка не найдена.");
        const found = await client.query<{ name: string; archived: boolean }>(
          "select name, archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
          [companyId, warehouseId],
        );
        const point = found.rows[0];
        if (!point) throw new ActionError("Точка не найдена.", 404);
        if (point.archived) throw new ActionError(`Точка «${point.name}» в архиве.`);
        requireDesk(access, warehouseId, point.name);
        const desk = await ensureDesk(client, companyId, warehouseId);
        accountId = desk.id;
        methodId = await cashMethodId(client, companyId);
        label = placeLabel("cash", point.name);
        shiftId = (await readOpenShift(client, companyId, desk.id))?.id ?? null;
      } else if (input.place === "place:cashless" || input.place === "place:bank") {
        const place = input.place === "place:cashless" ? "cashless" : "bank";
        accountId = (await placeAccount(client, companyId, place)).id;
        const method = await client.query<{ id: string }>(
          `select id from payment_methods where company_id = $1 and place = $2
           order by hidden_at is not null, income_only, sort_order, name limit 1`,
          [companyId, place],
        );
        if (!method.rows[0]) throw new ActionError(`Нет ни одного способа оплаты для места «${PLACE_LABELS[place]}». Добавьте его в «Статьи и способы оплаты».`);
        methodId = method.rows[0].id;
        label = PLACE_LABELS[place];
      } else {
        throw new ActionError("Выберите, где лежат деньги.");
      }
      const created = await insertOperation(client, companyId, {
        kind: "in",
        amount,
        opDate,
        accountId,
        methodId,
        categoryId: await systemCategoryId(client, companyId, "opening"),
        warehouseId,
        shiftId,
        comment: "Начальный остаток",
        createdBy: context.userId,
        createdByName: actorName(context),
      });
      await recordAudit(
        context,
        {
          action: "money_operation.opening",
          entityType: "money_operation",
          entityId: created.id,
          summary: `Начальный остаток № ${operationNumber(created.number)}: ${sum(amount)} ${unit}, ${label}`,
          details: { number: created.number, amount, opDate, place: label },
        },
        client,
      );
      return { number: created.number };
    });
  });
}
