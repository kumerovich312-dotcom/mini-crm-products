// Online orders: made by sales managers in the CRM from WhatsApp, Instagram, the phone… No "use server":
// the order actions call these inside their transactions.
//
// The way of an order: new → confirmed → packed → shipped / handed → done, or cancelled before the goods
// leave. A new order holds its goods for 24 hours, a confirmed one — until they leave the point. The goods
// are written off by a posted «Продажа» when the order is sent or handed over.

import type { PoolClient } from "pg";

import { todayInAppZone } from "@/lib/dates";
import { formatAmount } from "@/lib/money";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { findOrCreateCustomer, readCustomer } from "@/modules/customers/customers";
import { orderMoney, writeOrderMoney } from "@/modules/money/sales-money";
import { orderNumberText } from "@/modules/orders/sql";
import {
  CHANNEL_LABELS,
  DELIVERY_LABELS,
  ONLINE_CHANNELS,
  PAY_TERM_LABELS,
  STATUS_FLOW,
  STATUS_LABELS,
  goodsLeft,
  type Delivery,
  type OnlineChannel,
  type OrderInput,
  type OrderStatus,
  type PayTerm,
} from "@/modules/orders/types";
import { itemsText, variantSnapshots } from "@/modules/orders/variants";
import { postSaleDocument, reserveStock } from "@/modules/stock/sales";
import { noticeNewOrder } from "@/modules/telegram/notices";
import { recordAudit, type AuditActor } from "@/server/audit";
import { ActionError } from "@/server/context";

export const RESERVE_HOURS = 24;
const MAX_LINES = 200;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);
const money2 = (value: number) => Math.round(value * 100) / 100;
const qty3 = (value: number) => Math.round(value * 1000) / 1000;
export const actorLabel = (actor: AuditActor) => actor.fullName?.trim() || actor.login;

/** "1 290,50", "1290.5", 1290.5 → 1290.5; empty → `empty`. */
function parseNumber(value: unknown, empty: number | null): number | null {
  if (value === null || value === undefined) return empty;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/[\s  ]/g, "").replace(",", ".");
  if (!text) return empty;
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  return Number(text);
}

function money(value: unknown, label: string, empty = 0): number {
  const number = parseNumber(value, empty);
  if (number === null || !Number.isFinite(number) || number < 0 || number >= 1e11 || Math.abs(money2(number) - number) > 1e-6) {
    throw new ActionError(`${label}: введите сумму, например 1500 или 1499.50.`);
  }
  return money2(number);
}

function text(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const clean = value.trim().replace(/[ \t]+/g, " ");
  if (!clean) return null;
  if (clean.length > max) throw new ActionError(`${label}: не длиннее ${max} символов.`);
  return clean;
}

type ParsedLine = { variantId: string; quantity: number; price: number; discount: number; amount: number };

type ParsedOrder = {
  channel: OnlineChannel;
  customerId: string | null;
  newCustomer: { name: string; phone: string } | null;
  warehouseId: string;
  lines: ParsedLine[];
  itemsTotal: number;
  discount: number;
  deliveryCost: number;
  total: number;
  delivery: Delivery;
  deliveryAddress: string | null;
  deliveryWhen: string | null;
  courier: string | null;
  managerId: string | null;
  comment: string | null;
  payTerm: PayTerm;
  prepayment: { amount: number; methodId: string } | null;
};

/** Checks the order form. Nothing is read from the database here. */
export function parseOrderInput(input: OrderInput): ParsedOrder {
  if (!input || typeof input !== "object") throw new ActionError("Некорректные данные заказа.");
  const channel = input.channel as OnlineChannel;
  if (!ONLINE_CHANNELS.includes(channel)) throw new ActionError("Выберите, откуда пришёл заказ.");

  let customerId: string | null = null;
  let newCustomer: ParsedOrder["newCustomer"] = null;
  if (input.customerId) {
    if (!isUuid(input.customerId)) throw new ActionError("Клиент не найден.");
    customerId = input.customerId;
  } else if (input.newCustomer) {
    const name = text(input.newCustomer.name, "Имя клиента", 120);
    if (!name) throw new ActionError("Укажите имя нового клиента.");
    const phone = String(input.newCustomer.phone ?? "").trim();
    if (!phone || !normalizePhone(phone)) throw new ActionError("Телефон нового клиента: например 0555 123 456.");
    newCustomer = { name, phone };
  } else {
    throw new ActionError("Выберите клиента или добавьте нового.");
  }

  if (!isUuid(input.warehouseId)) throw new ActionError("Выберите точку, откуда берётся товар.");
  if (!Array.isArray(input.lines) || input.lines.length === 0) throw new ActionError("Добавьте в заказ товары.");
  if (input.lines.length > MAX_LINES) throw new ActionError(`В одном заказе — не больше ${MAX_LINES} строк.`);
  const lines = input.lines.map((line, index) => {
    const row = `Строка ${index + 1}`;
    if (!isUuid(line?.variantId)) throw new ActionError(`${row}: товар не найден.`);
    const quantity = parseNumber(line.quantity, null);
    if (quantity === null || quantity <= 0 || quantity >= 1e9 || Math.abs(qty3(quantity) - quantity) > 1e-9) {
      throw new ActionError(`${row}: количество больше нуля, до трёх знаков после запятой.`);
    }
    const price = money(line.price, `${row}, цена`, Number.NaN);
    const discount = money(line.discount ?? 0, `${row}, скидка`);
    const gross = money2(quantity * price);
    if (discount > gross) throw new ActionError(`${row}: скидка больше суммы строки.`);
    return { variantId: line.variantId, quantity: qty3(quantity), price, discount, amount: money2(gross - discount) };
  });
  const itemsTotal = money2(lines.reduce((sum, line) => sum + line.amount, 0));
  const discount = money(input.discount ?? 0, "Скидка на заказ");
  if (discount > itemsTotal) throw new ActionError("Скидка на заказ больше суммы товаров.");

  const delivery = input.delivery as Delivery;
  if (!(delivery in DELIVERY_LABELS)) throw new ActionError("Выберите способ получения.");
  const deliveryAddress = delivery === "pickup" ? null : text(input.deliveryAddress, "Адрес доставки", 300);
  if (delivery !== "pickup" && !deliveryAddress) throw new ActionError("Укажите адрес доставки.");
  const deliveryCost = delivery === "pickup" ? 0 : money(input.deliveryCost ?? 0, "Доставка");
  const deliveryWhen = text(input.deliveryWhen, "Когда доставить", 100);
  const courier = delivery === "pickup" ? null : text(input.courier, "Курьер", 120);

  const payTerm = input.payTerm as PayTerm;
  if (!(payTerm in PAY_TERM_LABELS)) throw new ActionError("Выберите, как клиент платит.");
  let prepayment: ParsedOrder["prepayment"] = null;
  if (input.prepayment && String(input.prepayment.amount ?? "").trim() !== "") {
    const amount = money(input.prepayment.amount, "Предоплата");
    if (amount > 0) {
      if (!isUuid(input.prepayment.methodId)) throw new ActionError("Выберите, как внесли предоплату.");
      prepayment = { amount, methodId: input.prepayment.methodId };
    }
  }
  const total = money2(itemsTotal - discount + deliveryCost);
  if (prepayment && prepayment.amount > total) throw new ActionError("Предоплата больше суммы заказа.");

  const managerId = input.managerId ? (isUuid(input.managerId) ? input.managerId : null) : null;
  if (input.managerId && !managerId) throw new ActionError("Менеджер не найден.");

  return {
    channel,
    customerId,
    newCustomer,
    warehouseId: input.warehouseId,
    lines,
    itemsTotal,
    discount,
    deliveryCost,
    total,
    delivery,
    deliveryAddress,
    deliveryWhen,
    courier,
    managerId,
    comment: typeof input.comment === "string" ? input.comment.trim().slice(0, 1000) || null : null,
    payTerm,
    prepayment,
  };
}

async function personName(client: PoolClient, companyId: string, userId: string): Promise<string | null> {
  const result = await client.query<{ name: string | null }>(
    `select coalesce(nullif(btrim(e.full_name), ''), nullif(btrim(p.full_name), ''), u.phone, u.email) as name
     from profiles p
     join users u on u.id = p.user_id
     left join employees e on e.user_id = p.user_id and e.company_id = p.company_id
     where p.company_id = $1 and p.user_id = $2`,
    [companyId, userId],
  );
  return result.rows[0]?.name ?? null;
}

async function readPoint(client: PoolClient, companyId: string, warehouseId: string) {
  const result = await client.query<{ id: string; name: string; archived: boolean }>(
    "select id, name, archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
    [companyId, warehouseId],
  );
  return result.rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Goods held for orders
// ---------------------------------------------------------------------------

type HeldLine = { id: string; variant_id: string; quantity: string; reserved: string };

/** The lines that take goods from a point: services hold nothing. */
async function orderLines(client: PoolClient, companyId: string, orderId: string): Promise<HeldLine[]> {
  const result = await client.query<HeldLine>(
    "select id, variant_id, quantity, reserved from order_items where company_id = $1 and order_id = $2 and not is_service order by variant_id, id",
    [companyId, orderId],
  );
  return result.rows;
}

/** Holds what is free at the point for each line, up to its quantity. Returns the pieces still short. */
export async function holdOrderGoods(client: PoolClient, companyId: string, orderId: string, warehouseId: string): Promise<number> {
  let short = 0;
  for (const line of await orderLines(client, companyId, orderId)) {
    const missing = qty3(Number(line.quantity) - Number(line.reserved));
    if (missing <= 0) continue;
    const held = await reserveStock(client, companyId, warehouseId, line.variant_id, missing);
    if (held > 0) await client.query("update order_items set reserved = reserved + $2 where id = $1", [line.id, held]);
    short = qty3(short + missing - held);
  }
  return short;
}

/** Lets go of everything the order holds at its point. */
export async function releaseOrderGoods(client: PoolClient, companyId: string, orderId: string, warehouseId: string): Promise<void> {
  for (const line of await orderLines(client, companyId, orderId)) {
    const reserved = Number(line.reserved);
    if (reserved <= 0) continue;
    await reserveStock(client, companyId, warehouseId, line.variant_id, -reserved);
    await client.query("update order_items set reserved = 0 where id = $1", [line.id]);
  }
}

/**
 * New orders not confirmed within 24 hours let go of their goods. Called before pages and the till read
 * what is free, so nothing waits for a timer.
 */
export async function releaseExpiredReserves(client: PoolClient, companyId: string): Promise<number> {
  const expired = await client.query<{ id: string; warehouse_id: string }>(
    `select o.id, o.warehouse_id from orders o
     where o.company_id = $1 and o.status = 'new' and o.reserve_until < now()
       and exists (select 1 from order_items i where i.company_id = o.company_id and i.order_id = o.id and i.reserved > 0)
     order by o.id
     limit 100
     for update of o skip locked`,
    [companyId],
  );
  for (const order of expired.rows) {
    await releaseOrderGoods(client, companyId, order.id, order.warehouse_id);
    await client.query(
      `insert into order_events (company_id, order_id, kind, text, author_id, author_name)
       values ($1, $2, 'edit', $3, null, 'Система')`,
      [companyId, order.id, `Резерв снят: заказ не подтвердили за ${RESERVE_HOURS} часа`],
    );
  }
  return expired.rows.length;
}

// ---------------------------------------------------------------------------
// Creating and changing an order
// ---------------------------------------------------------------------------

type LockedOrder = {
  id: string;
  number: number;
  channel: string;
  status: OrderStatus;
  warehouse_id: string;
  point_name: string;
  customer_id: string;
  customer_name: string;
  is_retail: boolean;
  items_total: string;
  discount: string;
  delivery_cost: string;
  total: string;
  pay_term: PayTerm;
  delivery: Delivery | null;
  delivery_address: string | null;
  delivery_when: string | null;
  courier: string | null;
  comment: string | null;
  manager_id: string | null;
  manager_name: string | null;
  register_code: string | null;
};

export async function lockOrder(client: PoolClient, companyId: string, orderId: string): Promise<LockedOrder> {
  if (!isUuid(orderId)) throw new ActionError("Заказ не найден.", 404);
  const result = await client.query<LockedOrder>(
    `select o.id, o.number, o.channel, o.status, o.warehouse_id, w.name as point_name, o.customer_id, c.name as customer_name,
            c.is_retail, o.items_total, o.discount, o.delivery_cost, o.total, o.pay_term, o.delivery, o.delivery_address,
            o.delivery_when, o.courier, o.comment, o.manager_id, o.manager_name, r.code as register_code
     from orders o
     join warehouses w on w.id = o.warehouse_id and w.company_id = o.company_id
     join customers c on c.id = o.customer_id and c.company_id = o.company_id
     left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
     where o.company_id = $1 and o.id = $2
     for update of o`,
    [companyId, orderId],
  );
  const order = result.rows[0];
  if (!order) throw new ActionError("Заказ не найден.", 404);
  return order;
}

/** What is still to pay for the order: total − returned goods − (paid − given back). */
async function orderBalance(client: PoolClient, companyId: string, order: { id: string; total: string }) {
  const money = (await orderMoney(client, companyId, [order.id])).get(order.id) ?? { paid: 0, refunded: 0 };
  const returned = await client.query<{ amount: string | null }>(
    "select sum(amount) as amount from order_returns where company_id = $1 and order_id = $2",
    [companyId, order.id],
  );
  const net = money2(money.paid - money.refunded);
  const returnedSum = Number(returned.rows[0].amount ?? 0);
  return { net, returned: returnedSum, due: money2(Number(order.total) - returnedSum - net) };
}

async function addEvent(client: PoolClient, companyId: string, orderId: string, kind: string, message: string, actor: AuditActor | null) {
  await client.query(
    `insert into order_events (company_id, order_id, kind, text, author_id, author_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [companyId, orderId, kind, message.slice(0, 1000), actor?.userId ?? null, actor ? actorLabel(actor).slice(0, 200) : "Система"],
  );
}

async function insertLines(client: PoolClient, companyId: string, orderId: string, lines: ParsedLine[]) {
  const variants = await variantSnapshots(client, companyId, lines.map((line) => line.variantId));
  for (const [index, line] of lines.entries()) {
    if (!variants.has(line.variantId)) throw new ActionError(`Строка ${index + 1}: товар удалён из каталога.`);
  }
  await client.query(
    `insert into order_items (company_id, order_id, variant_id, name, variant_label, sku, quantity, price, discount, amount,
                              is_service, in_percent, sort_order)
     select $1, $2, l.variant_id, l.name, l.label, l.sku, l.quantity, l.price, l.discount, l.amount, l.is_service, l.in_percent, l.position
     from unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[],
                 $11::boolean[], $12::boolean[])
       with ordinality as l(variant_id, name, label, sku, quantity, price, discount, amount, is_service, in_percent, position)`,
    [
      companyId,
      orderId,
      lines.map((line) => line.variantId),
      lines.map((line) => variants.get(line.variantId)!.name),
      lines.map((line) => variants.get(line.variantId)!.label),
      lines.map((line) => variants.get(line.variantId)!.sku),
      lines.map((line) => line.quantity),
      lines.map((line) => line.price),
      lines.map((line) => line.discount),
      lines.map((line) => line.amount),
      lines.map((line) => variants.get(line.variantId)!.isService),
      // Goods always count; a service — as its card says.
      lines.map((line) => !variants.get(line.variantId)!.isService || variants.get(line.variantId)!.inPercent),
    ],
  );
  return lines.map((line) => ({ ...variants.get(line.variantId)!, quantity: line.quantity, amount: line.amount }));
}

export type OrderRights = { pay: boolean; moneyManage: boolean };

/** Creates an online order or changes one whose goods have not left the point yet. */
export async function saveOrder(
  client: PoolClient,
  companyId: string,
  actor: AuditActor,
  input: OrderInput,
  rights: OrderRights,
  unit: string,
): Promise<{ id: string; number: string; short: number }> {
  const data = parseOrderInput(input);
  const point = await readPoint(client, companyId, data.warehouseId);
  if (!point) throw new ActionError("Точка не найдена.");

  const managerId = data.managerId ?? actor.userId;
  const managerName = managerId === actor.userId ? actorLabel(actor) : await personName(client, companyId, managerId);
  if (!managerName) throw new ActionError("Менеджер не найден в компании.");

  let customer: { id: string; name: string; isRetail: boolean; phone: string | null };
  if (data.customerId) {
    const found = await readCustomer(client, companyId, data.customerId);
    if (!found) throw new ActionError("Клиент не найден.");
    customer = { id: found.id, name: found.name, isRetail: found.isRetail, phone: found.phone };
  } else {
    const created = await findOrCreateCustomer(client, companyId, {
      name: data.newCustomer!.name,
      phone: data.newCustomer!.phone,
      source: data.channel,
      createdBy: actor.userId,
    });
    customer = { id: created.id, name: created.name, isRetail: false, phone: data.newCustomer!.phone };
    if (created.created) {
      await recordAudit(
        actor,
        { action: "customer.create", entityType: "customer", entityId: created.id, summary: `Новый клиент «${created.name}» из заказа`, details: { phone: data.newCustomer!.phone } },
        client,
      );
    }
  }

  const values = [
    data.channel,
    data.warehouseId,
    customer.id,
    data.itemsTotal,
    data.discount,
    data.deliveryCost,
    data.total,
    data.payTerm,
    data.delivery,
    data.deliveryAddress,
    data.deliveryWhen,
    data.courier,
    data.comment,
    managerId,
    managerName.slice(0, 200),
  ];

  if (!input.id) {
    if (point.archived) throw new ActionError(`Точка «${point.name}» в архиве — выберите другую.`);
    if (data.prepayment && !rights.pay) throw new ActionError("Принимать оплату по заказам вам не разрешено.");
    const created = await client.query<{ id: string; number: number }>(
      `insert into orders (company_id, channel, warehouse_id, customer_id, status, items_total, discount, delivery_cost, total,
                           pay_term, delivery, delivery_address, delivery_when, courier, comment, manager_id, manager_name,
                           reserve_until, created_by, created_by_name)
       values ($1, $2, $3, $4, 'new', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
               now() + make_interval(hours => $17), $18, $19)
       returning id, number`,
      [companyId, ...values, RESERVE_HOURS, actor.userId, actorLabel(actor).slice(0, 200)],
    );
    const orderId = created.rows[0].id;
    const numberText = orderNumberText(created.rows[0].number, null);
    const items = await insertLines(client, companyId, orderId, data.lines);
    const short = await holdOrderGoods(client, companyId, orderId, data.warehouseId);
    await addEvent(client, companyId, orderId, "created", `Заказ создан · ${CHANNEL_LABELS[data.channel]}`, actor);

    if (data.prepayment) {
      const op = await writeOrderMoney(client, companyId, {
        direction: "in",
        orderId,
        amount: data.prepayment.amount,
        methodId: data.prepayment.methodId,
        warehouseId: data.warehouseId,
        pointName: point.name,
        opDate: todayInAppZone(),
        comment: `Предоплата по заказу № ${numberText}`,
        counterparty: customer.isRetail ? null : customer.name,
        actor: { id: actor.userId, name: actorLabel(actor) },
        mode: "crm",
        manage: rights.moneyManage,
        unit,
      });
      await addEvent(client, companyId, orderId, "payment", `Предоплата ${formatAmount(data.prepayment.amount)} ${unit} (операция № ${op.number})`, actor);
    }

    await recordAudit(
      actor,
      {
        action: "order.create",
        entityType: "order",
        entityId: orderId,
        summary: `Заказ № ${numberText} на ${formatAmount(data.total)} ${unit} · ${customer.name} · ${CHANNEL_LABELS[data.channel]}`,
        details: {
          point: point.name,
          items: items.map((item) => ({ name: item.name, variant: item.label, quantity: item.quantity, amount: item.amount })),
          discount: data.discount,
          delivery: DELIVERY_LABELS[data.delivery],
          deliveryCost: data.deliveryCost,
          total: data.total,
          payTerm: PAY_TERM_LABELS[data.payTerm],
          prepayment: data.prepayment?.amount ?? 0,
          short,
        },
      },
      client,
    );
    await noticeNewOrder(client, {
      companyId,
      orderId,
      numberText,
      channelLabel: CHANNEL_LABELS[data.channel],
      customerName: customer.name,
      customerPhone: customer.phone ? formatPhone(customer.phone) : null,
      items: items.map((item) => ({ name: item.name, label: item.label, quantity: item.quantity })),
      total: data.total,
      unit,
      deliveryLabel: DELIVERY_LABELS[data.delivery],
      pointName: point.name,
      managerId,
      actorUserId: actor.userId,
    });
    return { id: orderId, number: numberText, short };
  }

  // Changing: only before the goods leave the point.
  const before = await lockOrder(client, companyId, input.id);
  if (before.channel === "shop") throw new ActionError("Продажу из кассы не меняют — оформите возврат.");
  if (goodsLeft(before.status) || before.status === "cancelled") {
    throw new ActionError(`Заказ № ${orderNumberText(before.number, null)} уже ${STATUS_LABELS[before.status].toLowerCase()} — его нельзя изменить.`);
  }
  if (point.archived && point.id !== before.warehouse_id) throw new ActionError(`Точка «${point.name}» в архиве — выберите другую.`);
  const balance = await orderBalance(client, companyId, before);
  if (balance.net > data.total + 0.005) {
    throw new ActionError(`По заказу уже оплачено ${formatAmount(balance.net)} ${unit} — больше новой суммы. Сначала верните разницу клиенту.`);
  }
  const oldItems = await client.query<{ name: string; variant_label: string | null; quantity: string; amount: string }>(
    "select name, variant_label, quantity, amount from order_items where company_id = $1 and order_id = $2 order by sort_order",
    [companyId, before.id],
  );

  await releaseOrderGoods(client, companyId, before.id, before.warehouse_id);
  await client.query("delete from order_items where company_id = $1 and order_id = $2", [companyId, before.id]);
  await client.query(
    `update orders set channel = $3, warehouse_id = $4, customer_id = $5, items_total = $6, discount = $7, delivery_cost = $8,
                       total = $9, pay_term = $10, delivery = $11, delivery_address = $12, delivery_when = $13, courier = $14,
                       comment = $15, manager_id = $16, manager_name = $17,
                       reserve_until = case when status = 'new' then now() + make_interval(hours => $18) else null end
     where company_id = $1 and id = $2`,
    [companyId, before.id, ...values, RESERVE_HOURS],
  );
  const items = await insertLines(client, companyId, before.id, data.lines);
  const short = await holdOrderGoods(client, companyId, before.id, data.warehouseId);

  const changes: string[] = [];
  const oldText = itemsText(oldItems.rows.map((row) => ({ name: row.name, label: row.variant_label, quantity: Number(row.quantity) })), 10);
  const newText = itemsText(items, 10);
  if (oldText !== newText) changes.push("товары");
  if (Number(before.total) !== data.total) changes.push(`сумма ${formatAmount(Number(before.total))} → ${formatAmount(data.total)}`);
  if (before.warehouse_id !== data.warehouseId) changes.push(`точка → «${point.name}»`);
  if (before.customer_id !== customer.id) changes.push(`клиент → «${customer.name}»`);
  if (before.delivery !== data.delivery || before.delivery_address !== data.deliveryAddress) changes.push("доставка");
  if (before.pay_term !== data.payTerm) changes.push(`оплата: ${PAY_TERM_LABELS[data.payTerm]}`);
  if (before.manager_id !== managerId) changes.push(`менеджер → ${managerName}`);
  if (before.comment !== data.comment) changes.push("комментарий");
  if (before.channel !== data.channel) changes.push(`канал → ${CHANNEL_LABELS[data.channel]}`);
  const numberText = orderNumberText(before.number, null);
  await addEvent(client, companyId, before.id, "edit", changes.length > 0 ? `Заказ изменён: ${changes.join(", ")}` : "Заказ сохранён без изменений", actor);
  await recordAudit(
    actor,
    {
      action: "order.update",
      entityType: "order",
      entityId: before.id,
      summary: `Изменён заказ № ${numberText}${changes.length > 0 ? `: ${changes.join(", ")}` : ""}`,
      details: {
        before: { items: oldText, total: Number(before.total), point: before.point_name, customer: before.customer_name, delivery: before.delivery, payTerm: before.pay_term },
        after: { items: newText, total: data.total, point: point.name, customer: customer.name, delivery: data.delivery, payTerm: data.payTerm },
      },
    },
    client,
  );
  return { id: before.id, number: numberText, short };
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const STATUS_TIME: Partial<Record<OrderStatus, string>> = {
  confirmed: "confirmed_at",
  packed: "packed_at",
  shipped: "shipped_at",
  handed: "handed_at",
  done: "done_at",
};

export async function changeOrderStatus(
  client: PoolClient,
  companyId: string,
  actor: AuditActor,
  orderId: string,
  to: OrderStatus,
  rights: { manage: boolean; ship: boolean },
  unit: string,
): Promise<{ status: OrderStatus }> {
  if (!STATUS_FLOW.includes(to)) throw new ActionError("Неизвестный статус.");
  const order = await lockOrder(client, companyId, orderId);
  const numberText = orderNumberText(order.number, order.register_code);
  if (order.channel === "shop") throw new ActionError("Продажа из кассы уже завершена.");
  const from = order.status;
  if (from === to) return { status: to };
  if (from === "cancelled") throw new ActionError(`Заказ № ${numberText} отменён.`);
  if (from === "done") throw new ActionError(`Заказ № ${numberText} уже завершён.`);

  const forward = STATUS_FLOW.indexOf(to) > STATUS_FLOW.indexOf(from);
  if (!forward && (goodsLeft(from) || to === "new")) {
    throw new ActionError(goodsLeft(from) ? "Товар уже ушёл с точки — назад статус не вернуть. Оформите возврат." : "Вернуть заказ в «Новый» нельзя.");
  }
  if (to === "shipped" && order.delivery === "pickup") throw new ActionError("Самовывоз не отправляют — отметьте «Выдан».");
  const needsManage = to === "confirmed";
  if (needsManage ? !rights.manage : !(rights.ship || rights.manage)) throw new ActionError("Недостаточно прав для этого действия.", 403);

  let short = 0;
  if (!goodsLeft(from) && goodsLeft(to)) {
    // The goods leave the point: what the order held is let go and the «Продажа» takes the pieces.
    const lines = await client.query<{ id: string; variant_id: string; quantity: string }>(
      "select id, variant_id, quantity from order_items where company_id = $1 and order_id = $2",
      [companyId, order.id],
    );
    await releaseOrderGoods(client, companyId, order.id, order.warehouse_id);
    const stock = await postSaleDocument(client, companyId, {
      warehouseId: order.warehouse_id,
      orderId: order.id,
      docDate: todayInAppZone(),
      source: "order",
      comment: `Заказ № ${numberText} · ${order.customer_name}`,
      lines: lines.rows.map((line) => ({ variantId: line.variant_id, quantity: Number(line.quantity) })),
      actor: { id: actor.userId, name: actorLabel(actor) },
      coverShortage: false,
      pointName: order.point_name,
    });
    await client.query(
      `update order_items i set unit_cost = c.cost
       from unnest($3::uuid[], $4::numeric[]) as c(variant_id, cost)
       where i.company_id = $1 and i.order_id = $2 and i.variant_id = c.variant_id`,
      [companyId, order.id, [...stock.costs.keys()], [...stock.costs.values()]],
    );
  } else if (!goodsLeft(to)) {
    // Confirmed or packed: the goods are held until they leave; what was let go is held again if free.
    short = await holdOrderGoods(client, companyId, order.id, order.warehouse_id);
  }

  const sets = ["status = $3"];
  const time = STATUS_TIME[to];
  if (time) sets.push(`${time} = coalesce(${time}, now())`);
  if (!forward && from === "packed") sets.push("packed_at = null");
  if (to !== "new") sets.push("reserve_until = null");
  await client.query(`update orders set ${sets.join(", ")} where company_id = $1 and id = $2`, [companyId, order.id, to]);

  const message = `${STATUS_LABELS[from]} → ${STATUS_LABELS[to]}${short > 0 ? ` (не хватает ${short} шт для резерва)` : ""}`;
  await addEvent(client, companyId, order.id, "status", message, actor);
  await recordAudit(
    actor,
    {
      action: "order.status",
      entityType: "order",
      entityId: order.id,
      summary: `Заказ № ${numberText}: ${message}`,
      details: { from, to, total: Number(order.total), unit, writtenOff: !goodsLeft(from) && goodsLeft(to) },
    },
    client,
  );
  return { status: to };
}

export async function cancelOrder(
  client: PoolClient,
  companyId: string,
  actor: AuditActor,
  orderId: string,
  reasonInput: string,
  unit: string,
): Promise<void> {
  const order = await lockOrder(client, companyId, orderId);
  const numberText = orderNumberText(order.number, order.register_code);
  if (order.channel === "shop") throw new ActionError("Продажу из кассы не отменяют — оформите возврат.");
  if (order.status === "cancelled") return;
  if (goodsLeft(order.status)) throw new ActionError("Товар уже ушёл с точки — оформите возврат вместо отмены.");
  const reason = text(reasonInput, "Причина", 300);
  if (!reason) throw new ActionError("Укажите причину отмены.");
  const balance = await orderBalance(client, companyId, order);
  if (balance.net > 0) {
    throw new ActionError(`По заказу оплачено ${formatAmount(balance.net)} ${unit}. Сначала верните деньги клиенту, потом отмените заказ.`);
  }
  await releaseOrderGoods(client, companyId, order.id, order.warehouse_id);
  await client.query(
    "update orders set status = 'cancelled', cancelled_at = now(), cancel_reason = $3, reserve_until = null where company_id = $1 and id = $2",
    [companyId, order.id, reason],
  );
  await addEvent(client, companyId, order.id, "cancel", `Заказ отменён: ${reason}`, actor);
  await recordAudit(
    actor,
    {
      action: "order.cancel",
      entityType: "order",
      entityId: order.id,
      summary: `Отменён заказ № ${numberText} на ${formatAmount(Number(order.total))} ${unit}: ${reason}`,
      details: { status: order.status, reason, total: Number(order.total) },
    },
    client,
  );
}

// ---------------------------------------------------------------------------
// Money of an order
// ---------------------------------------------------------------------------

export async function addOrderPayment(
  client: PoolClient,
  companyId: string,
  actor: AuditActor,
  input: { orderId: string; amount: unknown; methodId: unknown },
  rights: OrderRights,
  unit: string,
): Promise<{ due: number }> {
  if (!rights.pay) throw new ActionError("Принимать оплату по заказам вам не разрешено.", 403);
  const amount = money(input.amount, "Сумма", Number.NaN);
  if (amount <= 0) throw new ActionError("Сумма оплаты больше нуля.");
  if (!isUuid(input.methodId)) throw new ActionError("Выберите способ оплаты.");
  const order = await lockOrder(client, companyId, input.orderId);
  const numberText = orderNumberText(order.number, order.register_code);
  if (order.status === "cancelled") throw new ActionError("Заказ отменён.");
  const balance = await orderBalance(client, companyId, order);
  if (amount > balance.due + 0.005) {
    throw new ActionError(balance.due > 0 ? `К оплате осталось ${formatAmount(balance.due)} ${unit}.` : "Заказ уже оплачен полностью.");
  }
  const op = await writeOrderMoney(client, companyId, {
    direction: "in",
    orderId: order.id,
    amount,
    methodId: input.methodId,
    warehouseId: order.warehouse_id,
    pointName: order.point_name,
    opDate: todayInAppZone(),
    comment: order.channel === "shop" ? `Оплата долга по чеку ${numberText}` : `Оплата по заказу № ${numberText}`,
    counterparty: order.is_retail ? null : order.customer_name,
    actor: { id: actor.userId, name: actorLabel(actor) },
    mode: "crm",
    manage: rights.moneyManage,
    unit,
  });
  const due = money2(balance.due - amount);
  await addEvent(client, companyId, order.id, "payment", `Оплата ${formatAmount(amount)} ${unit} (операция № ${op.number})${due > 0 ? `, осталось ${formatAmount(due)}` : ", оплачено полностью"}`, actor);
  await recordAudit(
    actor,
    {
      action: "order.payment",
      entityType: "order",
      entityId: order.id,
      summary: `Оплата ${formatAmount(amount)} ${unit} по ${order.channel === "shop" ? "чеку" : "заказу №"} ${numberText} · ${order.customer_name}`,
      details: { amount, operation: op.number, dueBefore: balance.due, dueAfter: due },
    },
    client,
  );
  return { due };
}

/** Money back without goods: a prepayment before the order is cancelled, or what was paid over the total. */
export async function refundOrderMoney(
  client: PoolClient,
  companyId: string,
  actor: AuditActor,
  input: { orderId: string; amount: unknown; methodId: unknown; reason: unknown },
  rights: OrderRights,
  unit: string,
): Promise<void> {
  if (!rights.pay) throw new ActionError("Возвращать деньги по заказам вам не разрешено.", 403);
  const amount = money(input.amount, "Сумма", Number.NaN);
  if (amount <= 0) throw new ActionError("Сумма возврата больше нуля.");
  if (!isUuid(input.methodId)) throw new ActionError("Выберите, как вернуть деньги.");
  const reason = text(input.reason, "Причина", 200);
  const order = await lockOrder(client, companyId, input.orderId);
  const numberText = orderNumberText(order.number, order.register_code);
  const balance = await orderBalance(client, companyId, order);
  const delivered = order.channel === "shop" || goodsLeft(order.status);
  // After the goods left only an overpayment goes back without goods; goods come back by a return.
  const limit = delivered ? Math.max(0, money2(-balance.due)) : balance.net;
  if (amount > limit + 0.005) {
    throw new ActionError(
      limit > 0
        ? `Вернуть можно не больше ${formatAmount(limit)} ${unit}.`
        : delivered
          ? "Переплаты нет. Если клиент вернул товар — оформите возврат товара."
          : "По заказу ничего не оплачено.",
    );
  }
  const op = await writeOrderMoney(client, companyId, {
    direction: "out",
    orderId: order.id,
    amount,
    methodId: input.methodId,
    warehouseId: order.warehouse_id,
    pointName: order.point_name,
    opDate: todayInAppZone(),
    comment: `Возврат денег по ${order.channel === "shop" ? "чеку" : "заказу №"} ${numberText}${reason ? `: ${reason}` : ""}`,
    counterparty: order.is_retail ? null : order.customer_name,
    actor: { id: actor.userId, name: actorLabel(actor) },
    mode: "crm",
    manage: true,
    unit,
  });
  await addEvent(client, companyId, order.id, "payment", `Возврат денег ${formatAmount(amount)} ${unit} (операция № ${op.number})${reason ? `: ${reason}` : ""}`, actor);
  await recordAudit(
    actor,
    {
      action: "order.refund",
      entityType: "order",
      entityId: order.id,
      summary: `Возврат денег ${formatAmount(amount)} ${unit} по ${order.channel === "shop" ? "чеку" : "заказу №"} ${numberText} · ${order.customer_name}`,
      details: { amount, operation: op.number, reason, paidBefore: balance.net },
    },
    client,
  );
}

export async function addOrderComment(client: PoolClient, companyId: string, actor: AuditActor, orderId: string, message: unknown): Promise<void> {
  const clean = typeof message === "string" ? message.trim().slice(0, 1000) : "";
  if (!clean) throw new ActionError("Напишите комментарий.");
  const order = await lockOrder(client, companyId, orderId);
  await addEvent(client, companyId, order.id, "comment", clean, actor);
}
