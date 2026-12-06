// Sales at a till and goods brought back. No "use server": the till routes (/api/pos/*) and the order actions
// call these inside their transactions. A sale is an order of channel 'shop', done at once: its goods leave the
// point by a posted «Продажа», its money comes by operations of «Выручка магазина».

import type { PoolClient } from "pg";

import { todayInAppZone } from "@/lib/dates";
import { formatAmount } from "@/lib/money";
import { normalizePhone } from "@/lib/phone";
import { findOrCreateCustomer, retailCustomerId } from "@/modules/customers/customers";
import { orderMoney, paymentMethod, writeOrderMoney } from "@/modules/money/sales-money";
import { orderNumberText } from "@/modules/orders/sql";
import { variantSnapshots } from "@/modules/orders/variants";
import type { FlagKind } from "@/modules/orders/types";
import type { PosReturnInput, PosSale } from "@/modules/pos/types";
import { postReturnDocument, postSaleDocument } from "@/modules/stock/sales";
import { recordAudit, type AuditActor } from "@/server/audit";
import { ActionError } from "@/server/context";
import { isRole, type Role } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_DISCOUNT_PERCENT = 15;
const MAX_ITEMS = 300;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);
const money2 = (value: number) => Math.round(value * 100) / 100;
const qty3 = (value: number) => Math.round(value * 1000) / 1000;

function moneyValue(value: unknown, label: string): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number < 0 || number >= 1e11 || Math.abs(money2(number) - number) > 1e-6) {
    throw new ActionError(`${label}: некорректная сумма.`);
  }
  return money2(number);
}

function quantityValue(value: unknown, label: string): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0 || number >= 1e9 || Math.abs(qty3(number) - number) > 1e-9) {
    throw new ActionError(`${label}: некорректное количество.`);
  }
  return qty3(number);
}

export type Seller = { userId: string; name: string; login: string; role: Role; rights: { sell: boolean; return: boolean; discount: boolean } };

/** A person of the company by their user id: name, role and till rights. */
export async function readSeller(client: Pick<PoolClient, "query">, companyId: string, userId: string): Promise<Seller | null> {
  if (!isUuid(userId)) return null;
  const result = await client.query<{ role: string; name: string | null; login: string }>(
    `select p.role, coalesce(nullif(btrim(e.full_name), ''), nullif(btrim(p.full_name), '')) as name, coalesce(u.phone, u.email) as login
     from profiles p
     join users u on u.id = p.user_id
     left join employees e on e.user_id = p.user_id and e.company_id = p.company_id
     where p.company_id = $1 and p.user_id = $2`,
    [companyId, userId],
  );
  const row = result.rows[0];
  if (!row || !isRole(row.role)) return null;
  const rights = await loadPermissions(companyId, row.role);
  return {
    userId,
    name: row.name ?? row.login,
    login: row.login,
    role: row.role,
    rights: { sell: rights.includes("pos.sell"), return: rights.includes("pos.return"), discount: rights.includes("pos.discount") },
  };
}

export const auditActor = (companyId: string, seller: Seller): AuditActor => ({
  userId: seller.userId,
  login: seller.login,
  companyId,
  role: seller.role,
  fullName: seller.name,
});

export type TillContext = {
  companyId: string;
  register: { id: string; code: string; name: string; warehouseId: string; pointName: string };
  unit: string;
};

/**
 * Writes one sale that came from a till. Never refuses a sale for business reasons — it already happened in
 * the shop: what looks wrong is kept as a flag (sold more than the books had, a big discount without the
 * right, a renumbered receipt). Refuses only data that cannot be written (unknown goods or seller).
 */
export async function postShopSale(
  client: PoolClient,
  till: TillContext,
  sale: PosSale,
): Promise<{ status: "ok" | "duplicate"; orderId: string; number: string }> {
  const { companyId, register } = till;
  if (!isUuid(sale?.id)) throw new ActionError("Чек без номера устройства.");

  const existing = await client.query<{ id: string; number: number }>(
    "select id, number from orders where company_id = $1 and device_sale_id = $2",
    [companyId, sale.id],
  );
  if (existing.rows[0]) {
    return { status: "duplicate", orderId: existing.rows[0].id, number: orderNumberText(existing.rows[0].number, register.code) };
  }

  // A seller removed from the company while the till was offline: the sale still happened.
  let seller = await readSeller(client, companyId, sale.sellerId);
  if (!seller && isUuid(sale.sellerId)) {
    const user = await client.query<{ login: string }>("select coalesce(phone, email) as login from users where id = $1", [sale.sellerId]);
    if (user.rows[0]) {
      seller = {
        userId: sale.sellerId,
        name: String(sale.sellerName ?? "").trim().slice(0, 200) || user.rows[0].login,
        login: user.rows[0].login,
        role: "seller",
        rights: { sell: true, return: false, discount: false },
      };
    }
  }
  if (!seller) throw new ActionError("Продавец чека не найден.");
  const soldAtMs = Date.parse(sale.soldAt);
  if (!Number.isFinite(soldAtMs)) throw new ActionError("Неверное время продажи.");
  const soldAt = new Date(Math.min(soldAtMs, Date.now())).toISOString();
  const docDate = todayInAppZone(new Date(soldAt));
  let number = Number(sale.number);
  if (!Number.isInteger(number) || number <= 0 || number > 99_999_999) throw new ActionError("Неверный номер чека.");

  if (!Array.isArray(sale.items) || sale.items.length === 0) throw new ActionError("В чеке нет товаров.");
  if (sale.items.length > MAX_ITEMS) throw new ActionError(`В одном чеке — не больше ${MAX_ITEMS} строк.`);
  const items = sale.items.map((item, index) => {
    const row = `Строка ${index + 1}`;
    if (!isUuid(item?.variantId)) throw new ActionError(`${row}: товар не найден.`);
    const quantity = quantityValue(item.quantity, row);
    const price = moneyValue(item.price, row);
    const discount = moneyValue(item.discount ?? 0, row);
    const gross = money2(quantity * price);
    if (discount > gross) throw new ActionError(`${row}: скидка больше суммы.`);
    return { variantId: item.variantId, quantity, price, discount, gross, amount: money2(gross - discount) };
  });

  const variantById = await variantSnapshots(client, companyId, items.map((item) => item.variantId));
  for (const [index, item] of items.entries()) {
    if (!variantById.has(item.variantId)) throw new ActionError(`Строка ${index + 1}: товар удалён из каталога.`);
  }

  const itemsTotal = money2(items.reduce((total, item) => total + item.amount, 0));
  const discount = moneyValue(sale.discount ?? 0, "Скидка на чек");
  if (discount > itemsTotal) throw new ActionError("Скидка на чек больше суммы товаров.");
  const total = money2(itemsTotal - discount);

  if (!Array.isArray(sale.payments)) throw new ActionError("Неверные оплаты чека.");
  const payments: Array<{ methodId: string; amount: number; name: string }> = [];
  for (const payment of sale.payments) {
    if (!isUuid(payment?.methodId)) throw new ActionError("Способ оплаты не найден.");
    const amount = moneyValue(payment.amount, "Оплата");
    if (amount === 0) continue;
    const method = await paymentMethod(client, companyId, payment.methodId);
    if (!method || method.place === "bank") throw new ActionError("Способ оплаты не найден.");
    payments.push({ methodId: method.id, amount, name: method.name });
  }
  const paid = money2(payments.reduce((sum, payment) => sum + payment.amount, 0));
  if (paid > total + 0.005) throw new ActionError("Оплачено больше суммы чека.");
  const debt = money2(total - paid);

  const flags: Array<{ kind: FlagKind; text: string }> = [];
  const gross = items.reduce((sum, item) => sum + item.gross, 0);
  const allDiscounts = items.reduce((sum, item) => sum + item.discount, 0) + discount;
  if (gross > 0 && (allDiscounts / gross) * 100 > MAX_DISCOUNT_PERCENT + 0.01 && !seller.rights.discount) {
    flags.push({ kind: "big_discount", text: `Скидка ${Math.round((allDiscounts / gross) * 100)}% без права «Большие скидки»` });
  }

  // The customer: «Розничный покупатель», a known one, or a new one the till added (maybe offline).
  const retailId = await retailCustomerId(client, companyId);
  let customerId = retailId;
  let customerName = "Розничный покупатель";
  if (sale.customer?.kind === "existing" && isUuid(sale.customer.id)) {
    const found = await client.query<{ id: string; name: string }>("select id, name from customers where company_id = $1 and id = $2", [
      companyId,
      sale.customer.id,
    ]);
    if (found.rows[0]) {
      customerId = found.rows[0].id;
      customerName = found.rows[0].name;
    } else {
      flags.push({ kind: "unknown_customer", text: `Клиент «${String(sale.customer.name ?? "").slice(0, 60)}» не найден — продажа на розничного` });
    }
  } else if (sale.customer?.kind === "new" && isUuid(sale.customer.id)) {
    // A phone typed wrong at the till does not stop the sale: the customer is kept without it.
    const rawPhone = typeof sale.customer.phone === "string" ? sale.customer.phone.trim() : "";
    const created = await findOrCreateCustomer(client, companyId, {
      id: sale.customer.id,
      name: String(sale.customer.name ?? ""),
      phone: rawPhone && normalizePhone(rawPhone) ? rawPhone : null,
      source: "shop",
      createdBy: seller.userId,
    });
    customerId = created.id;
    customerName = created.name;
  }
  const retail = customerId === retailId;
  if (debt > 0 && retail) flags.push({ kind: "debt_retail", text: `В долг ${formatAmount(debt)} без имени клиента` });

  // Two devices of one till (one was unbound while offline) may give the same number: the later gets the next one.
  await client.query("select 1 from pos_registers where id = $1 for update", [register.id]);
  const taken = await client.query("select 1 from orders where register_id = $1 and number = $2", [register.id, number]);
  if (taken.rows[0]) {
    const next = await client.query<{ next: number }>(
      "select greatest((select coalesce(max(number), 0) from orders where register_id = $1), (select last_number from pos_registers where id = $1)) + 1 as next",
      [register.id],
    );
    flags.push({ kind: "renumbered", text: `На кассе был № ${orderNumberText(number, register.code)} — дан следующий номер` });
    number = next.rows[0].next;
  }
  const numberText = orderNumberText(number, register.code);

  const order = await client.query<{ id: string }>(
    `insert into orders (company_id, channel, number, register_id, warehouse_id, customer_id, status, items_total, discount, total,
                         pay_term, manager_id, manager_name, device_sale_id, synced_at, flags, done_at, created_by, created_by_name, created_at)
     values ($1, 'shop', $2, $3, $4, $5, 'done', $6, $7, $8, $9, $10, $11, $12, now(), $13, $14, $10, $11, $14)
     returning id`,
    [
      companyId,
      number,
      register.id,
      register.warehouseId,
      customerId,
      itemsTotal,
      discount,
      total,
      debt > 0 ? "debt" : "now",
      seller.userId,
      seller.name.slice(0, 200),
      sale.id,
      JSON.stringify(flags),
      soldAt,
    ],
  );
  const orderId = order.rows[0].id;

  await client.query(
    `insert into order_items (company_id, order_id, variant_id, name, variant_label, sku, quantity, price, discount, amount,
                              is_service, in_percent, sort_order)
     select $1, $2, i.variant_id, i.name, i.label, i.sku, i.quantity, i.price, i.discount, i.amount, i.is_service, i.in_percent, i.position
     from unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[],
                 $11::boolean[], $12::boolean[])
       with ordinality as i(variant_id, name, label, sku, quantity, price, discount, amount, is_service, in_percent, position)`,
    [
      companyId,
      orderId,
      items.map((item) => item.variantId),
      items.map((item) => variantById.get(item.variantId)!.name),
      items.map((item) => variantById.get(item.variantId)!.label),
      items.map((item) => variantById.get(item.variantId)!.sku),
      items.map((item) => item.quantity),
      items.map((item) => item.price),
      items.map((item) => item.discount),
      items.map((item) => item.amount),
      items.map((item) => variantById.get(item.variantId)!.isService),
      // Goods always count; a service — as its card says.
      items.map((item) => !variantById.get(item.variantId)!.isService || variantById.get(item.variantId)!.inPercent),
    ],
  );

  const stock = await postSaleDocument(client, companyId, {
    warehouseId: register.warehouseId,
    orderId,
    docDate,
    source: "pos",
    comment: `Чек ${numberText}`,
    lines: items.map((item) => ({ variantId: item.variantId, quantity: item.quantity })),
    actor: { id: seller.userId, name: seller.name },
    coverShortage: true,
    pointName: register.pointName,
  });
  await client.query(
    `update order_items i set unit_cost = c.cost
     from unnest($3::uuid[], $4::numeric[]) as c(variant_id, cost)
     where i.company_id = $1 and i.order_id = $2 and i.variant_id = c.variant_id`,
    [companyId, orderId, [...stock.costs.keys()], [...stock.costs.values()]],
  );
  if (stock.oversold.length > 0) {
    for (const line of stock.oversold) {
      const variant = variantById.get(line.variantId);
      flags.push({
        kind: "oversold",
        text: `${variant?.name ?? "Товар"}${variant?.label ? ` ${variant.label}` : ""}: продано больше, чем было (−${line.missing})`,
      });
    }
    await client.query("update orders set flags = $3 where company_id = $1 and id = $2", [companyId, orderId, JSON.stringify(flags)]);
  }

  for (const payment of payments) {
    await writeOrderMoney(client, companyId, {
      direction: "in",
      orderId,
      amount: payment.amount,
      methodId: payment.methodId,
      warehouseId: register.warehouseId,
      pointName: register.pointName,
      opDate: docDate,
      comment: `Продажа ${numberText}`,
      counterparty: retail ? null : customerName,
      actor: { id: seller.userId, name: seller.name },
      mode: "till",
      unit: till.unit,
    });
  }

  await client.query("update pos_registers set last_number = greatest(last_number, $2) where id = $1", [register.id, number]);
  await client.query(
    `insert into order_events (company_id, order_id, kind, text, author_id, author_name, created_at)
     values ($1, $2, 'created', $3, $4, $5, $6)`,
    [companyId, orderId, `Продажа в кассе «${register.name}»`, seller.userId, seller.name, soldAt],
  );
  await recordAudit(
    auditActor(companyId, seller),
    {
      action: "sale.create",
      entityType: "order",
      entityId: orderId,
      summary: `Продажа ${numberText} на ${formatAmount(total)} ${till.unit} · ${customerName}${debt > 0 ? `, в долг ${formatAmount(debt)}` : ""}`,
      details: {
        register: register.name,
        point: register.pointName,
        total,
        discount: allDiscounts,
        payments: payments.map((payment) => ({ method: payment.name, amount: payment.amount })),
        debt,
        flags: flags.map((flag) => flag.text),
        soldAt,
      },
    },
    client,
  );
  return { status: "ok", orderId, number: numberText };
}

// ---------------------------------------------------------------------------
// Returns
// ---------------------------------------------------------------------------

type ReturnableItem = {
  id: string;
  variant_id: string;
  name: string;
  variant_label: string | null;
  quantity: string;
  returned: string;
  price: string;
  amount: string;
  unit_cost: string | null;
};

/**
 * What each line cost the customer: the line after its own discount and its share of the receipt discount.
 * The last line takes the rounding, so the lines add up to the receipt exactly.
 */
export function lineNets(items: Array<{ id: string; amount: number }>, discount: number): Map<string, number> {
  const itemsTotal = items.reduce((sum, item) => sum + item.amount, 0);
  const nets = new Map<string, number>();
  let left = discount;
  items.forEach((item, index) => {
    const share =
      index === items.length - 1 ? Math.min(left, item.amount) : Math.min(left, money2(itemsTotal > 0 ? (item.amount / itemsTotal) * discount : 0));
    left = money2(left - share);
    nets.set(item.id, money2(item.amount - share));
  });
  return nets;
}

export async function returnableItems(client: Pick<PoolClient, "query">, companyId: string, orderId: string) {
  const result = await client.query<ReturnableItem>(
    `select id, variant_id, name, variant_label, quantity, returned, price, amount, unit_cost
     from order_items where company_id = $1 and order_id = $2 order by sort_order`,
    [companyId, orderId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    variantId: row.variant_id,
    name: row.name,
    label: row.variant_label,
    quantity: Number(row.quantity),
    returned: Number(row.returned),
    price: Number(row.price),
    amount: Number(row.amount),
    unitCost: row.unit_cost === null ? null : Number(row.unit_cost),
  }));
}

/**
 * Goods brought back: a posted «Возврат от покупателя» at the point, the money given back by the method
 * (not more than was paid — the rest lowers what the customer owes), the lines marked returned.
 */
export async function returnOrderGoods(
  client: PoolClient,
  companyId: string,
  input: {
    orderId: string;
    items: PosReturnInput["items"];
    methodId: string | null;
    reason: string;
    source: "pos" | "order";
    registerId: string | null;
    deviceReturnId: string | null;
    actor: AuditActor;
    unit: string;
    /** Where the goods come back and the money goes out: a till at another point; by default the order’s point. */
    at?: { warehouseId: string; pointName: string } | null;
    /** A return made at a till without internet: when it was made and the money already handed back. */
    returnedAt?: string | null;
    refund?: number | null;
  },
): Promise<{ returnId: string; amount: number; refunded: number; number: string; duplicate: boolean }> {
  const order = await client.query<{
    id: string;
    number: number;
    code: string | null;
    channel: string;
    status: string;
    warehouse_id: string;
    point_name: string;
    items_total: string;
    discount: string;
    customer_name: string;
    is_retail: boolean;
    created_at: Date;
  }>(
    `select o.id, o.number, r.code, o.channel, o.status, o.warehouse_id, w.name as point_name, o.items_total, o.discount,
            c.name as customer_name, c.is_retail, o.created_at
     from orders o
     join warehouses w on w.id = o.warehouse_id and w.company_id = o.company_id
     join customers c on c.id = o.customer_id and c.company_id = o.company_id
     left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
     where o.company_id = $1 and o.id = $2
     for update of o`,
    [companyId, input.orderId],
  );
  const row = order.rows[0];
  if (!row) throw new ActionError("Чек или заказ не найден.", 404);
  const numberText = orderNumberText(row.number, row.code);
  if (input.deviceReturnId) {
    const done = await client.query<{ id: string; amount: string; refunded: string }>(
      "select id, amount, refunded from order_returns where company_id = $1 and device_return_id = $2",
      [companyId, input.deviceReturnId],
    );
    if (done.rows[0]) {
      return { returnId: done.rows[0].id, amount: Number(done.rows[0].amount), refunded: Number(done.rows[0].refunded), number: numberText, duplicate: true };
    }
  }
  if (row.channel !== "shop" && !["shipped", "handed", "done"].includes(row.status)) {
    throw new ActionError(`Заказ № ${numberText} ещё не выдан: товар не уходил с точки — отмените заказ вместо возврата.`);
  }
  const reason = input.reason.trim().replace(/\s+/g, " ").slice(0, 300);
  if (!reason) throw new ActionError("Укажите причину возврата.");
  if (!Array.isArray(input.items) || input.items.length === 0) throw new ActionError("Выберите, что возвращают.");

  const lines = await returnableItems(client, companyId, input.orderId);
  const byId = new Map(lines.map((line) => [line.id, line]));
  const nets = lineNets(lines, Number(row.discount));
  const earlier = await client.query<{ order_item_id: string; amount: string }>(
    "select order_item_id, sum(amount) as amount from order_return_items where company_id = $1 and order_item_id = any($2::uuid[]) group by order_item_id",
    [companyId, lines.map((line) => line.id)],
  );
  const returnedMoney = new Map(earlier.rows.map((entry) => [entry.order_item_id, Number(entry.amount)]));
  const picked: Array<{ line: (typeof lines)[number]; quantity: number; amount: number }> = [];
  for (const item of input.items) {
    // A till without internet knows a line by its place in the receipt (as it was sent) and its goods.
    const position = Number(item?.position);
    const line = isUuid(item?.orderItemId)
      ? byId.get(item.orderItemId)
      : row.channel === "shop" && Number.isInteger(position) && position >= 1
        ? lines[position - 1]
        : undefined;
    if (!line) throw new ActionError("Строка чека не найдена.");
    if (item.variantId && item.variantId !== line.variantId) throw new ActionError(`Строка чека «${line.name}» не совпадает с товаром на кассе.`);
    if (picked.some((entry) => entry.line.id === line.id)) throw new ActionError(`«${line.name}» указан в возврате дважды.`);
    const quantity = quantityValue(item.quantity, line.name);
    if (quantity > qty3(line.quantity - line.returned) + 1e-9) {
      throw new ActionError(`«${line.name}»: вернуть можно не больше ${qty3(line.quantity - line.returned)} шт.`);
    }
    // The last pieces of a line take what is left of it, so a full return gives back the line to the cent.
    const net = nets.get(line.id) ?? line.amount;
    const last = Math.abs(qty3(line.returned + quantity) - line.quantity) < 1e-9;
    const amount = last ? money2(net - (returnedMoney.get(line.id) ?? 0)) : money2((net * quantity) / line.quantity);
    picked.push({ line, quantity, amount: Math.max(0, amount) });
  }
  const amount = money2(picked.reduce((sum, item) => sum + item.amount, 0));

  // Money back: not more than the customer has paid for this receipt and not got back yet.
  const money = (await orderMoney(client, companyId, [input.orderId])).get(input.orderId) ?? { paid: 0, refunded: 0 };
  const canRefund = Math.max(0, money2(money.paid - money.refunded));
  // A till that made the return without internet has already handed the money: not more than that.
  const handed = input.refund === null || input.refund === undefined ? Number.POSITIVE_INFINITY : moneyValue(input.refund, "Возврат денег");
  const refunded = Math.min(amount, canRefund, handed);
  if (refunded > 0 && !input.methodId) throw new ActionError("Выберите, как вернуть деньги.");

  // The time the return was made: a till sends it later without internet; never before the sale, never ahead.
  const madeMs = input.returnedAt ? Date.parse(input.returnedAt) : Number.NaN;
  const madeAt = Number.isFinite(madeMs) ? new Date(Math.min(Date.now(), Math.max(madeMs, new Date(row.created_at).getTime()))) : new Date();
  const docDate = todayInAppZone(madeAt);
  const point = input.at ?? { warehouseId: row.warehouse_id, pointName: row.point_name };
  const documentId = await postReturnDocument(client, companyId, {
    warehouseId: point.warehouseId,
    orderId: input.orderId,
    docDate,
    source: input.source,
    reason: `Возврат по ${row.channel === "shop" ? "чеку" : "заказу №"} ${numberText}: ${reason}`,
    lines: picked.map((item) => ({ variantId: item.line.variantId, quantity: item.quantity, unitCost: item.line.unitCost })),
    actor: { id: input.actor.userId, name: input.actor.fullName?.trim() || input.actor.login },
  });

  let operationId: string | null = null;
  if (refunded > 0 && input.methodId) {
    const op = await writeOrderMoney(client, companyId, {
      direction: "out",
      orderId: input.orderId,
      amount: refunded,
      methodId: input.methodId,
      warehouseId: point.warehouseId,
      pointName: point.pointName,
      opDate: docDate,
      comment: `Возврат по ${row.channel === "shop" ? "чеку" : "заказу №"} ${numberText}`,
      counterparty: row.is_retail ? null : row.customer_name,
      actor: { id: input.actor.userId, name: input.actor.fullName?.trim() || input.actor.login },
      mode: input.source === "pos" ? "till" : "crm",
      manage: true,
      unit: input.unit,
    });
    operationId = op.id;
  }

  const created = await client.query<{ id: string }>(
    `insert into order_returns (company_id, order_id, warehouse_id, register_id, amount, refunded, reason, device_return_id,
                                stock_document_id, operation_id, created_by, created_by_name, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     returning id`,
    [
      companyId,
      input.orderId,
      point.warehouseId,
      input.registerId,
      amount,
      refunded,
      reason,
      input.deviceReturnId,
      documentId,
      operationId,
      input.actor.userId,
      input.actor.fullName?.trim() || input.actor.login,
      madeAt.toISOString(),
    ],
  );
  const returnId = created.rows[0].id;
  await client.query(
    `insert into order_return_items (return_id, company_id, order_item_id, quantity, amount)
     select $1, $2, r.item_id, r.quantity, r.amount
     from unnest($3::uuid[], $4::numeric[], $5::numeric[]) as r(item_id, quantity, amount)`,
    [returnId, companyId, picked.map((item) => item.line.id), picked.map((item) => item.quantity), picked.map((item) => item.amount)],
  );
  for (const item of picked) {
    await client.query("update order_items set returned = returned + $3 where company_id = $1 and id = $2", [companyId, item.line.id, item.quantity]);
  }

  const what = picked.map((item) => `${item.line.name}${item.line.label ? ` ${item.line.label}` : ""} × ${item.quantity}`).join(", ");
  const moneyText =
    refunded > 0
      ? `вернули ${formatAmount(refunded)} ${input.unit}${refunded < amount ? `, долг меньше на ${formatAmount(money2(amount - refunded))}` : ""}`
      : `долг меньше на ${formatAmount(amount)} ${input.unit}`;
  await client.query(
    `insert into order_events (company_id, order_id, kind, text, author_id, author_name, created_at)
     values ($1, $2, 'return', $3, $4, $5, $6)`,
    [
      companyId,
      input.orderId,
      `Возврат: ${what}; ${moneyText}. ${reason}`.slice(0, 1000),
      input.actor.userId,
      input.actor.fullName?.trim() || input.actor.login,
      madeAt.toISOString(),
    ],
  );
  await recordAudit(
    input.actor,
    {
      action: "sale.return",
      entityType: "order",
      entityId: input.orderId,
      summary: `Возврат по ${row.channel === "shop" ? "чеку" : "заказу №"} ${numberText} на ${formatAmount(amount)} ${input.unit}: ${moneyText}`,
      details: {
        items: picked.map((item) => ({ name: item.line.name, quantity: item.quantity, amount: item.amount })),
        amount,
        refunded,
        reason,
        ...(input.returnedAt ? { returnedAt: madeAt.toISOString(), offline: true } : {}),
      },
    },
    client,
  );
  return { returnId, amount, refunded, number: numberText, duplicate: false };
}
