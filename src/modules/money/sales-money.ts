// Money of sales and orders: a payment comes in by its method, a refund goes out. No "use server": the orders
// module calls these inside its transactions. Balances move only by operations (migration 0016).

import type { PoolClient } from "pg";

import { insertOperation, placeLabel, requireBalance } from "@/modules/money/operations";
import { ensureDesk, placeAccount } from "@/modules/money/places";
import { lockAccount } from "@/modules/money/posting";
import { systemCategoryId } from "@/modules/money/settings";
import { readOpenShift } from "@/modules/money/shifts";
import type { MoneyPlace } from "@/modules/money/types";
import { ActionError } from "@/server/context";

export type OrderMoneyInput = {
  direction: "in" | "out";
  orderId: string;
  amount: number;
  methodId: string;
  /** The point of the till or of the order: cash goes to its desk, card and MKassa show in its shift. */
  warehouseId: string;
  pointName: string;
  opDate: string;
  comment: string;
  counterparty: string | null;
  actor: { id: string | null; name: string };
  /**
   * till — the money already changed hands: a desk without an open shift does not stop it;
   * crm — a desk that works by shifts takes cash only in an open shift (unless `manage`).
   */
  mode: "till" | "crm";
  manage?: boolean;
  unit: string;
};

export type PaymentMethodRef = { id: string; name: string; place: MoneyPlace; hidden: boolean; incomeOnly: boolean };

export async function paymentMethod(client: PoolClient, companyId: string, methodId: string): Promise<PaymentMethodRef | null> {
  const result = await client.query<{ id: string; name: string; place: MoneyPlace; hidden: boolean; income_only: boolean }>(
    "select id, name, place, hidden_at is not null as hidden, income_only from payment_methods where company_id = $1 and id = $2",
    [companyId, methodId],
  );
  const row = result.rows[0];
  return row ? { id: row.id, name: row.name, place: row.place, hidden: row.hidden, incomeOnly: row.income_only } : null;
}

/** Writes the payment or refund of an order. Returns the operation. */
export async function writeOrderMoney(client: PoolClient, companyId: string, input: OrderMoneyInput): Promise<{ id: string; number: number }> {
  const method = await paymentMethod(client, companyId, input.methodId);
  if (!method) throw new ActionError("Способ оплаты не найден.");
  if (input.direction === "out" && method.incomeOnly) {
    throw new ActionError(`«${method.name}» — только для прихода: деньги так не вернуть. Выберите другой способ.`);
  }

  let accountId: string;
  let shiftId: string | null = null;
  if (method.place === "cash") {
    const desk = await ensureDesk(client, companyId, input.warehouseId);
    accountId = desk.id;
    await lockAccount(client, companyId, accountId);
    shiftId = (await readOpenShift(client, companyId, desk.id))?.id ?? null;
    if (!shiftId && desk.shiftsEnabled && input.mode === "crm" && !input.manage) {
      throw new ActionError(`Касса «${input.pointName}» работает по сменам: наличные принимают в открытой смене. Выберите безналичный способ или откройте смену.`);
    }
  } else {
    accountId = (await placeAccount(client, companyId, method.place)).id;
    await lockAccount(client, companyId, accountId);
    // Card and MKassa taken at a till show in the shift of the point's desk.
    if (input.mode === "till") {
      const desk = await client.query<{ shift_id: string | null }>(
        `select s.id as shift_id
         from money_accounts a
         left join cash_shifts s on s.account_id = a.id and s.closed_at is null
         where a.company_id = $1 and a.kind = 'cash' and a.warehouse_id = $2`,
        [companyId, input.warehouseId],
      );
      shiftId = desk.rows[0]?.shift_id ?? null;
    }
  }

  if (input.direction === "out") {
    await requireBalance(client, companyId, accountId, input.amount, placeLabel(method.place, input.pointName), input.unit);
  }

  return insertOperation(client, companyId, {
    kind: input.direction,
    amount: input.amount,
    opDate: input.opDate,
    accountId,
    methodId: method.id,
    categoryId: await systemCategoryId(client, companyId, input.direction === "in" ? "sale" : "sale_refund"),
    warehouseId: input.warehouseId,
    shiftId,
    counterparty: input.counterparty?.slice(0, 200) ?? null,
    comment: input.comment.slice(0, 500),
    orderId: input.orderId,
    createdBy: input.actor.id,
    createdByName: input.actor.name,
  });
}

/** Payments and refunds of orders: paid (net of cancelled operations) and given back, per order. */
export async function orderMoney(
  client: Pick<PoolClient, "query">,
  companyId: string,
  orderIds: string[],
): Promise<Map<string, { paid: number; refunded: number }>> {
  if (orderIds.length === 0) return new Map();
  const result = await client.query<{ order_id: string; paid: string; refunded: string }>(
    `select o.order_id,
            coalesce(sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'sale'), 0) as paid,
            coalesce(sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'sale_refund'), 0) as refunded
     from money_operations o
     join money_categories c on c.id = o.category_id and c.company_id = o.company_id
     where o.company_id = $1 and o.order_id = any($2::uuid[])
     group by o.order_id`,
    [companyId, orderIds],
  );
  return new Map(result.rows.map((row) => [row.order_id, { paid: Number(row.paid), refunded: Number(row.refunded) }]));
}
