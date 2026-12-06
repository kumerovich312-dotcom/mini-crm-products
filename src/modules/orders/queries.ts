// Reads of orders and shop sales for the CRM pages. No "use server": the order actions call these after
// checking rights; companyId always comes from the session.

import type { Pool, PoolClient } from "pg";

import { APP_TIME_ZONE, todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { customerHit } from "@/modules/customers/customers";
import { searchProductIds } from "@/modules/catalog/product-search";
import { orderNumberText } from "@/modules/orders/sql";
import {
  DELIVERY_LABELS,
  goodsLeft,
  type Delivery,
  type OrderCardRow,
  type OrderChannel,
  type OrderEventView,
  type OrderItemView,
  type OrderPaymentView,
  type OrderReturnView,
  type OrderStatus,
  type OrderVariantHit,
  type OrderView,
  type PayTerm,
  type ShopSaleRow,
} from "@/modules/orders/types";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import { variantAxisOrder } from "@/modules/stock/documents";
import type { VariantOptions } from "@/types/database";

type Runner = Pool | PoolClient;
const money2 = (value: number) => Math.round(value * 100) / 100;

export const PHOTO_SQL = (product: string) => `(select coalesce(m.thumbnail_url, m.processed_url, m.original_url)
   from product_media m
   where m.company_id = ${product}.company_id and m.product_id = ${product}.id and m.media_type = 'photo'
   order by m.sort_order, m.created_at limit 1)`;

/** Paid (net of cancelled operations) and given back, returned goods: one row per order `o`. */
const MONEY_LATERAL = `
  left join lateral (
    select coalesce(sum(op.amount * case when op.reverses_id is null then 1 else -1 end) filter (where mc.system_key = 'sale'), 0) as paid,
           coalesce(sum(op.amount * case when op.reverses_id is null then 1 else -1 end) filter (where mc.system_key = 'sale_refund'), 0) as refunded
    from money_operations op
    join money_categories mc on mc.id = op.category_id and mc.company_id = op.company_id
    where op.company_id = o.company_id and op.order_id = o.id
  ) pay on true
  left join lateral (
    select coalesce(sum(r.amount), 0) as returned from order_returns r where r.company_id = o.company_id and r.order_id = o.id
  ) ret on true`;

// ---------------------------------------------------------------------------
// Board and list of online orders
// ---------------------------------------------------------------------------

type CardDbRow = {
  id: string;
  number: number;
  channel: OrderChannel;
  status: OrderStatus;
  customer_name: string;
  vip: boolean;
  items: string | null;
  items_count: number;
  total: string;
  paid: string;
  refunded: string;
  returned: string;
  pay_term: PayTerm;
  delivery: Delivery | null;
  delivery_when: string | null;
  courier: string | null;
  point_name: string;
  manager_name: string | null;
  created_at: string;
  reserve_until: string | null;
  short: string;
  left_at: string | null;
};

const CARD_SELECT = `
  select o.id, o.number, o.channel, o.status, c.name as customer_name, c.vip,
         (select string_agg(i.name || coalesce(' ' || i.variant_label, '') || case when i.quantity <> 1 then ' × ' || trim(trailing '.' from trim(trailing '0' from i.quantity::text)) else '' end, ', ' order by i.sort_order)
          from (select * from order_items i where i.company_id = o.company_id and i.order_id = o.id order by i.sort_order limit 3) i) as items,
         (select count(*)::int from order_items i where i.company_id = o.company_id and i.order_id = o.id) as items_count,
         o.total, pay.paid, pay.refunded, ret.returned, o.pay_term, o.delivery, o.delivery_when, o.courier,
         w.name as point_name, o.manager_name, o.created_at, o.reserve_until,
         (select coalesce(sum(i.quantity - i.reserved), 0) from order_items i where i.company_id = o.company_id and i.order_id = o.id and not i.is_service) as short,
         coalesce(o.handed_at, o.shipped_at, o.done_at) as left_at
  from orders o
  join customers c on c.id = o.customer_id and c.company_id = o.company_id
  join warehouses w on w.id = o.warehouse_id and w.company_id = o.company_id
  ${MONEY_LATERAL}`;

function cardRow(row: CardDbRow): OrderCardRow {
  const total = Number(row.total);
  const paid = money2(Number(row.paid) - Number(row.refunded));
  const due = Math.max(0, money2(total - Number(row.returned) - paid));
  const extra = row.items_count > 3 ? ` и ещё ${row.items_count - 3}` : "";
  const deliveryText = !row.delivery
    ? ""
    : row.delivery === "pickup"
      ? `${DELIVERY_LABELS.pickup} · ${row.point_name}`
      : [DELIVERY_LABELS[row.delivery], row.courier, row.delivery_when].filter(Boolean).join(" · ");
  return {
    id: row.id,
    number: orderNumberText(row.number, null),
    channel: row.channel,
    status: row.status,
    customerName: row.customer_name,
    customerVip: row.vip,
    items: `${row.items ?? ""}${extra}`,
    total,
    paid,
    due,
    payTerm: row.pay_term,
    delivery: row.delivery,
    deliveryText,
    pointName: row.point_name,
    managerName: row.manager_name,
    createdAt: row.created_at,
    reserveUntil: row.status === "new" ? row.reserve_until : null,
    short: goodsLeft(row.status) || row.status === "cancelled" ? 0 : Number(row.short),
  };
}

export type OrderFilters = { query: string; channel: string; manager: string; status: string };

function filterWhere(filters: OrderFilters, params: unknown[]): string[] {
  const where = ["o.company_id = $1", "o.channel <> 'shop'"];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const text = filters.query.trim().slice(0, 100);
  if (text) {
    const digits = text.replace(/\D/g, "");
    const like = add(`%${text.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`);
    const parts = [`lower(c.name) like ${like}`];
    if (/^№?\s*\d{1,8}$/.test(text)) parts.push(`o.number = ${add(Number(digits))}`);
    if (digits.length >= 3) parts.push(`c.phone like ${add(`%${digits.replace(/^0/, "")}%`)}`);
    where.push(`(${parts.join(" or ")})`);
  }
  if (filters.channel) where.push(`o.channel = ${add(filters.channel)}`);
  if (filters.manager === "none") where.push("o.manager_id is null");
  else if (/^[0-9a-f-]{36}$/i.test(filters.manager)) where.push(`o.manager_id = ${add(filters.manager)}::uuid`);
  return where;
}

export const BOARD_COLUMNS: Array<{ status: OrderStatus; label: string }> = [
  { status: "new", label: "Новый" },
  { status: "confirmed", label: "Подтверждён" },
  { status: "packed", label: "Собран" },
  { status: "shipped", label: "Отправлен" },
  { status: "handed", label: "Выдан сегодня" },
];

/** Orders in work and those handed over today, grouped by status. */
export async function boardOrders(companyId: string, filters: OrderFilters) {
  const params: unknown[] = [companyId];
  const where = filterWhere(filters, params);
  params.push(todayInAppZone(), APP_TIME_ZONE);
  const today = `$${params.length - 1}::date`;
  const zone = `$${params.length}`;
  const result = await getPool().query<CardDbRow>(
    `${CARD_SELECT}
     where ${where.join(" and ")}
       and (o.status in ('new', 'confirmed', 'packed', 'shipped')
            or (o.status in ('handed', 'done') and (coalesce(o.handed_at, o.done_at) at time zone ${zone})::date = ${today}))
     order by o.created_at desc
     limit 600`,
    params,
  );
  return BOARD_COLUMNS.map((column) => {
    const rows = result.rows
      .filter((row) => (column.status === "handed" ? row.status === "handed" || row.status === "done" : row.status === column.status))
      .map(cardRow);
    return { ...column, rows: rows.slice(0, 40), count: rows.length, sum: money2(rows.reduce((sum, row) => sum + row.total, 0)) };
  });
}

export async function listOrders(companyId: string, filters: OrderFilters, page: number, pageSize: number) {
  const params: unknown[] = [companyId];
  const where = filterWhere(filters, params);
  if (filters.status === "active") where.push("o.status in ('new', 'confirmed', 'packed', 'shipped', 'handed')");
  else if (filters.status === "unpaid") {
    where.push(`o.status <> 'cancelled' and o.total - coalesce(ret.returned, 0) - (pay.paid - pay.refunded) > 0.004`);
  } else if (/^(new|confirmed|packed|shipped|handed|done|cancelled)$/.test(filters.status)) {
    params.push(filters.status);
    where.push(`o.status = $${params.length}`);
  }
  const [rows, count] = await Promise.all([
    getPool().query<CardDbRow>(
      `${CARD_SELECT}
       where ${where.join(" and ")}
       order by o.created_at desc
       limit ${pageSize} offset ${(page - 1) * pageSize}`,
      params,
    ),
    getPool().query<{ count: number }>(
      `select count(*)::int as count
       from orders o
       join customers c on c.id = o.customer_id and c.company_id = o.company_id
       ${MONEY_LATERAL}
       where ${where.join(" and ")}`,
      params,
    ),
  ]);
  return { rows: rows.rows.map(cardRow), total: count.rows[0].count };
}

export async function ordersSummary(companyId: string) {
  const result = await getPool().query<{ today: number; today_sum: string; waiting: number; unpaid: string; reserved: string }>(
    `select count(*) filter (where (o.created_at at time zone $3)::date = $2::date and o.status <> 'cancelled')::int as today,
            coalesce(sum(o.total) filter (where (o.created_at at time zone $3)::date = $2::date and o.status <> 'cancelled'), 0) as today_sum,
            count(*) filter (where o.status = 'new')::int as waiting,
            coalesce(sum(greatest(o.total - ret.returned - (pay.paid - pay.refunded), 0)) filter (where o.status <> 'cancelled'), 0) as unpaid,
            (select coalesce(sum(i.reserved), 0) from order_items i join orders x on x.id = i.order_id and x.company_id = i.company_id
             where i.company_id = $1 and x.status in ('new', 'confirmed', 'packed')) as reserved
     from orders o
     ${MONEY_LATERAL}
     where o.company_id = $1 and o.channel <> 'shop'`,
    [companyId, todayInAppZone(), APP_TIME_ZONE],
  );
  const row = result.rows[0];
  return { today: row.today, todaySum: Number(row.today_sum), waiting: row.waiting, unpaid: Number(row.unpaid), reserved: Number(row.reserved) };
}

/** People who have orders or may take them: the managers filter and the order form. */
export async function orderManagers(companyId: string): Promise<Array<{ id: string; name: string }>> {
  const result = await getPool().query<{ id: string; name: string | null }>(
    `select p.user_id as id, coalesce(nullif(btrim(e.full_name), ''), nullif(btrim(p.full_name), ''), u.phone, u.email) as name
     from profiles p
     join users u on u.id = p.user_id
     left join employees e on e.user_id = p.user_id and e.company_id = p.company_id
     where p.company_id = $1 and p.disabled_at is null and p.role in ('owner', 'admin', 'manager')
     order by 2`,
    [companyId],
  );
  return result.rows.filter((row): row is { id: string; name: string } => Boolean(row.name));
}

// ---------------------------------------------------------------------------
// One order
// ---------------------------------------------------------------------------

export async function readOrderView(runner: Runner, companyId: string, orderId: string): Promise<OrderView | null> {
  const result = await runner.query<{
    id: string;
    number: number;
    channel: OrderChannel;
    status: OrderStatus;
    register_name: string | null;
    register_code: string | null;
    warehouse_id: string;
    point_name: string;
    customer_id: string;
    items_total: string;
    discount: string;
    delivery_cost: string;
    total: string;
    paid: string;
    refunded: string;
    returned: string;
    pay_term: PayTerm;
    delivery: Delivery | null;
    delivery_address: string | null;
    delivery_when: string | null;
    courier: string | null;
    comment: string | null;
    manager_id: string | null;
    manager_name: string | null;
    reserve_until: string | null;
    flags: Array<{ kind: string; text: string }>;
    created_at: string;
    synced_at: string | null;
    confirmed_at: string | null;
    packed_at: string | null;
    shipped_at: string | null;
    handed_at: string | null;
    done_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
    created_by_name: string;
  }>(
    `select o.id, o.number, o.channel, o.status, r.name as register_name, r.code as register_code, o.warehouse_id, w.name as point_name,
            o.customer_id, o.items_total, o.discount, o.delivery_cost, o.total, pay.paid, pay.refunded, ret.returned, o.pay_term,
            o.delivery, o.delivery_address, o.delivery_when, o.courier, o.comment, o.manager_id, o.manager_name, o.reserve_until,
            o.flags, o.created_at, o.synced_at, o.confirmed_at, o.packed_at, o.shipped_at, o.handed_at, o.done_at, o.cancelled_at,
            o.cancel_reason, o.created_by_name
     from orders o
     join warehouses w on w.id = o.warehouse_id and w.company_id = o.company_id
     left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
     ${MONEY_LATERAL}
     where o.company_id = $1 and o.id = $2`,
    [companyId, orderId],
  );
  const order = result.rows[0];
  if (!order) return null;

  const [items, payments, events, returns, customer] = await Promise.all([
    runner.query<{
      id: string;
      variant_id: string;
      product_id: string;
      name: string;
      variant_label: string | null;
      sku: string | null;
      image: string | null;
      quantity: string;
      price: string;
      discount: string;
      amount: string;
      reserved: string;
      returned: string;
      free: string | null;
      is_service: boolean;
    }>(
      `select i.id, i.variant_id, v.product_id, i.name, i.variant_label, i.sku, ${PHOTO_SQL("p")} as image,
              i.quantity, i.price, i.discount, i.amount, i.reserved, i.returned, b.quantity - b.reserved as free,
              i.is_service
       from order_items i
       join product_variants v on v.id = i.variant_id and v.company_id = i.company_id
       join products p on p.id = v.product_id and p.company_id = v.company_id
       left join stock_balances b on b.company_id = i.company_id and b.warehouse_id = $3 and b.variant_id = i.variant_id
       where i.company_id = $1 and i.order_id = $2
       order by i.sort_order`,
      [companyId, orderId, order.warehouse_id],
    ),
    runner.query<{
      id: string;
      number: number;
      created_at: string;
      method: string | null;
      amount: string;
      refund: boolean;
      cancelled: boolean;
      by_name: string;
    }>(
      `select op.id, op.number, op.created_at, m.name as method, op.amount, c.system_key = 'sale_refund' as refund,
              exists (select 1 from money_operations x where x.company_id = op.company_id and x.reverses_id = op.id) as cancelled,
              op.created_by_name as by_name
       from money_operations op
       join money_categories c on c.id = op.category_id and c.company_id = op.company_id
       left join payment_methods m on m.id = op.method_id and m.company_id = op.company_id
       where op.company_id = $1 and op.order_id = $2 and op.reverses_id is null
       order by op.created_at`,
      [companyId, orderId],
    ),
    runner.query<{ id: string; kind: string; text: string; author_name: string; created_at: string }>(
      "select id, kind, text, author_name, created_at from order_events where company_id = $1 and order_id = $2 order by id",
      [companyId, orderId],
    ),
    runner.query<{ id: string; created_at: string; amount: string; refunded: string; reason: string | null; by_name: string; items: string | null }>(
      `select r.id, r.created_at, r.amount, r.refunded, r.reason, r.created_by_name as by_name,
              (select string_agg(i.name || coalesce(' ' || i.variant_label, '') || ' × ' || trim(trailing '.' from trim(trailing '0' from ri.quantity::text)), ', ')
               from order_return_items ri join order_items i on i.id = ri.order_item_id and i.company_id = ri.company_id
               where ri.return_id = r.id) as items
       from order_returns r
       where r.company_id = $1 and r.order_id = $2
       order by r.created_at`,
      [companyId, orderId],
    ),
    customerHit(runner, companyId, order.customer_id),
  ]);

  const left = order.channel === "shop" || goodsLeft(order.status);
  const itemViews: OrderItemView[] = items.rows.map((row) => ({
    id: row.id,
    variantId: row.variant_id,
    productId: row.product_id,
    name: row.name,
    variantLabel: row.variant_label,
    sku: row.sku,
    image: row.image,
    quantity: Number(row.quantity),
    price: Number(row.price),
    discount: Number(row.discount),
    amount: Number(row.amount),
    reserved: Number(row.reserved),
    returned: Number(row.returned),
    free: left || order.status === "cancelled" ? null : Number(row.free ?? 0),
    isService: row.is_service,
  }));
  const paymentViews: OrderPaymentView[] = payments.rows.map((row) => ({
    id: row.id,
    number: row.number,
    createdAt: row.created_at,
    method: row.method,
    amount: Number(row.amount),
    refund: row.refund,
    cancelled: row.cancelled,
    byName: row.by_name,
  }));
  const eventViews: OrderEventView[] = events.rows.map((row) => ({
    id: Number(row.id),
    kind: row.kind,
    text: row.text,
    authorName: row.author_name,
    createdAt: row.created_at,
  }));
  const returnViews: OrderReturnView[] = returns.rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    amount: Number(row.amount),
    refunded: Number(row.refunded),
    reason: row.reason,
    byName: row.by_name,
    items: row.items ?? "",
  }));

  const paid = money2(Number(order.paid) - Number(order.refunded));
  const returned = Number(order.returned);
  const total = Number(order.total);
  return {
    id: order.id,
    number: orderNumberText(order.number, order.register_code),
    channel: order.channel,
    status: order.status,
    isSale: order.channel === "shop",
    registerName: order.register_name,
    warehouseId: order.warehouse_id,
    pointName: order.point_name,
    customer: {
      id: order.customer_id,
      name: customer?.name ?? "Клиент",
      phone: customer?.phone ?? null,
      vip: customer?.vip ?? false,
      isRetail: customer?.isRetail ?? false,
      purchases: customer?.purchases ?? 0,
      spent: customer?.spent ?? 0,
      debt: customer?.debt ?? 0,
    },
    items: itemViews,
    itemsTotal: Number(order.items_total),
    discount: Number(order.discount),
    deliveryCost: Number(order.delivery_cost),
    total,
    paid,
    returned,
    due: order.status === "cancelled" ? 0 : money2(total - returned - paid),
    payTerm: order.pay_term,
    delivery: order.delivery,
    deliveryAddress: order.delivery_address,
    deliveryWhen: order.delivery_when,
    courier: order.courier,
    comment: order.comment,
    managerId: order.manager_id,
    managerName: order.manager_name,
    reserveUntil: order.status === "new" ? order.reserve_until : null,
    flags: Array.isArray(order.flags) ? order.flags : [],
    times: {
      created: order.created_at,
      synced: order.synced_at,
      ...(order.confirmed_at ? { confirmed: order.confirmed_at } : {}),
      ...(order.packed_at ? { packed: order.packed_at } : {}),
      ...(order.shipped_at ? { shipped: order.shipped_at } : {}),
      ...(order.handed_at ? { handed: order.handed_at } : {}),
      ...(order.done_at ? { done: order.done_at } : {}),
      ...(order.cancelled_at ? { cancelled: order.cancelled_at } : {}),
    },
    createdByName: order.created_by_name,
    payments: paymentViews,
    events: eventViews,
    returns: returnViews,
    cancelReason: order.cancel_reason,
  };
}

/** Payment methods for orders: everything but the bank (a bank transfer is written in «Деньги»). */
export async function orderMethods(companyId: string) {
  const result = await getPool().query<{ id: string; name: string; place: "cash" | "cashless" | "bank"; income_only: boolean }>(
    `select id, name, place, income_only from payment_methods
     where company_id = $1 and hidden_at is null
     order by sort_order, name`,
    [companyId],
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, place: row.place, incomeOnly: row.income_only }));
}

export async function sellingPoints(companyId: string) {
  const result = await getPool().query<{ id: string; name: string; is_main: boolean }>(
    "select id, name, is_main from warehouses where company_id = $1 and archived_at is null order by sort_order, name",
    [companyId],
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, isMain: row.is_main }));
}

// ---------------------------------------------------------------------------
// Goods for the order form: by barcode, article or name, with what is free at each point
// ---------------------------------------------------------------------------

export async function findOrderVariants(companyId: string, query: string): Promise<OrderVariantHit[]> {
  const text = query.trim().slice(0, 100);
  if (!text) return [];
  const pool = getPool();
  const exact = await pool.query<{ id: string }>(
    "select id from product_variants where company_id = $1 and (barcode = $2 or upper(sku) = upper($2)) limit 5",
    [companyId, text],
  );
  let variantIds = exact.rows.map((row) => row.id);
  if (variantIds.length === 0) {
    const found = await searchProductIds(companyId, { query: text }, { limit: 8, order: "name" });
    if (found.ids.length > 0) {
      const variants = await pool.query<{ id: string }>(
        `select v.id from product_variants v
         where v.company_id = $1 and v.product_id = any($2::uuid[]) and v.is_active
         order by array_position($2::uuid[], v.product_id), v.sort_order, v.sku
         limit 40`,
        [companyId, found.ids],
      );
      variantIds = variants.rows.map((row) => row.id);
    }
  }
  return variantHits(pool, companyId, variantIds);
}

export async function variantHits(runner: Runner, companyId: string, variantIds: string[]): Promise<OrderVariantHit[]> {
  if (variantIds.length === 0) return [];
  const [rows, stock, axes] = await Promise.all([
    runner.query<{
      id: string;
      product_id: string;
      name: string;
      options: VariantOptions | null;
      sku: string;
      barcode: string | null;
      price: string;
      image: string | null;
      is_service: boolean;
      price_at_sale: boolean;
    }>(
      `select v.id, v.product_id, p.name, v.options, v.sku, v.barcode, coalesce(v.price, p.price) as price, ${PHOTO_SQL("p")} as image,
              p.kind = 'service' as is_service, p.price_at_sale
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and v.id = any($2::uuid[])
       order by array_position($2::uuid[], v.id)`,
      [companyId, variantIds],
    ),
    runner.query<{ variant_id: string; warehouse_id: string; name: string; free: string }>(
      `select b.variant_id, w.id as warehouse_id, w.name, b.quantity - b.reserved as free
       from stock_balances b
       join warehouses w on w.id = b.warehouse_id and w.company_id = b.company_id
       where b.company_id = $1 and b.variant_id = any($2::uuid[]) and w.archived_at is null and b.quantity <> 0
       order by w.sort_order, w.name`,
      [companyId, variantIds],
    ),
    variantAxisOrder(companyId, runner),
  ]);
  return rows.rows.map((row) => ({
    variantId: row.id,
    productId: row.product_id,
    name: row.name,
    variantLabel: variantLabel(row.options ?? {}, axes),
    sku: row.sku,
    barcode: row.barcode,
    price: Number(row.price),
    image: row.image,
    stock: stock.rows
      .filter((entry) => entry.variant_id === row.id)
      .map((entry) => ({ warehouseId: entry.warehouse_id, name: entry.name, free: Number(entry.free) })),
    isService: row.is_service,
    priceAtSale: row.price_at_sale,
  }));
}

// ---------------------------------------------------------------------------
// «Продажи магазинов»: receipts that came from the tills
// ---------------------------------------------------------------------------

export function periodRange(period: string): { from: string; to: string; period: "today" | "yesterday" | "week" | "month" } {
  const today = todayInAppZone();
  const shift = (days: number) => {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  switch (period) {
    case "yesterday":
      return { from: shift(-1), to: shift(-1), period: "yesterday" };
    case "week":
      return { from: shift(-6), to: today, period: "week" };
    case "month":
      return { from: `${today.slice(0, 8)}01`, to: today, period: "month" };
    default:
      return { from: today, to: today, period: "today" };
  }
}

export async function shopSales(companyId: string, input: { period: string; register: string; page: number; pageSize: number }) {
  const range = periodRange(input.period);
  const params: unknown[] = [companyId, range.from, range.to, APP_TIME_ZONE];
  const where = ["o.company_id = $1", "o.channel = 'shop'", "(o.created_at at time zone $4)::date between $2::date and $3::date"];
  if (/^[0-9a-f-]{36}$/i.test(input.register)) {
    params.push(input.register);
    where.push(`o.register_id = $${params.length}::uuid`);
  }
  const pool = getPool();
  const [rows, summary, registers, methods] = await Promise.all([
    pool.query<{
      id: string;
      number: number;
      code: string;
      register_name: string;
      created_at: string;
      synced_at: string | null;
      point_name: string;
      seller_name: string | null;
      customer_id: string;
      customer_name: string;
      is_retail: boolean;
      total: string;
      paid: string;
      refunded: string;
      returned: string;
      payments: string | null;
      flags: Array<{ kind: string; text: string }>;
    }>(
      `select o.id, o.number, r.code, r.name as register_name, o.created_at, o.synced_at, w.name as point_name,
              o.manager_name as seller_name, o.customer_id, c.name as customer_name, c.is_retail, o.total,
              pay.paid, pay.refunded, ret.returned, o.flags,
              (select string_agg(m.name || ' ' || trim_scale(op.amount)::text, ', ' order by op.created_at)
               from money_operations op
               join money_categories mc on mc.id = op.category_id and mc.company_id = op.company_id and mc.system_key = 'sale'
               left join payment_methods m on m.id = op.method_id and m.company_id = op.company_id
               where op.company_id = o.company_id and op.order_id = o.id and op.reverses_id is null
                 and not exists (select 1 from money_operations x where x.company_id = op.company_id and x.reverses_id = op.id)) as payments
       from orders o
       join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
       join warehouses w on w.id = o.warehouse_id and w.company_id = o.company_id
       join customers c on c.id = o.customer_id and c.company_id = o.company_id
       ${MONEY_LATERAL}
       where ${where.join(" and ")}
       order by o.created_at desc
       limit ${input.pageSize} offset ${(input.page - 1) * input.pageSize}`,
      params,
    ),
    pool.query<{ count: number; revenue: string; returned: string; debt: string }>(
      `select count(*)::int as count, coalesce(sum(o.total), 0) as revenue, coalesce(sum(ret.returned), 0) as returned,
              coalesce(sum(greatest(o.total - ret.returned - (pay.paid - pay.refunded), 0)), 0) as debt
       from orders o
       ${MONEY_LATERAL}
       where ${where.join(" and ")}`,
      params,
    ),
    pool.query<{ id: string; name: string; point_name: string; code: string; last_seen_at: string | null }>(
      `select r.id, r.name, w.name as point_name, r.code,
              (select max(d.last_seen_at) from pos_devices d where d.register_id = r.id and d.revoked_at is null) as last_seen_at
       from pos_registers r
       join warehouses w on w.id = r.warehouse_id and w.company_id = r.company_id
       where r.company_id = $1 and r.archived_at is null
       order by w.sort_order, r.code`,
      [companyId],
    ),
    pool.query<{ place: string; amount: string }>(
      `select m.place, coalesce(sum(op.amount * case when op.reverses_id is null then 1 else -1 end), 0) as amount
       from orders o
       join money_operations op on op.company_id = o.company_id and op.order_id = o.id
       join money_categories mc on mc.id = op.category_id and mc.company_id = op.company_id and mc.system_key = 'sale'
       join payment_methods m on m.id = op.method_id and m.company_id = op.company_id
       where ${where.join(" and ")}
       group by m.place`,
      params,
    ),
  ]);
  const sums = summary.rows[0];
  const revenue = money2(Number(sums.revenue) - Number(sums.returned));
  const byPlace = new Map(methods.rows.map((row) => [row.place, Number(row.amount)]));
  // A till is «без связи» when it has not been in touch for 10 minutes.
  const offlineAfter = Date.now() - 10 * 60_000;
  const saleRows: ShopSaleRow[] = rows.rows.map((row) => {
    const paid = money2(Number(row.paid) - Number(row.refunded));
    return {
      id: row.id,
      number: orderNumberText(row.number, row.code),
      createdAt: row.created_at,
      syncedAt: row.synced_at,
      pointName: row.point_name,
      registerName: row.register_name,
      sellerName: row.seller_name,
      customerName: row.customer_name,
      customerId: row.customer_id,
      customerRetail: row.is_retail,
      total: Number(row.total),
      payments: row.payments ?? "",
      due: Math.max(0, money2(Number(row.total) - Number(row.returned) - paid)),
      returned: Number(row.returned),
      flags: Array.isArray(row.flags) ? row.flags : [],
    };
  });
  return {
    period: range.period,
    rows: saleRows,
    total: sums.count,
    summary: {
      revenue,
      count: sums.count,
      average: sums.count > 0 ? money2(Number(sums.revenue) / sums.count) : 0,
      cash: byPlace.get("cash") ?? 0,
      cashless: money2((byPlace.get("cashless") ?? 0) + (byPlace.get("bank") ?? 0)),
      debt: Number(sums.debt),
      returned: Number(sums.returned),
    },
    registers: registers.rows.map((row) => ({ id: row.id, name: `${row.name} (${row.code})`, pointName: row.point_name })),
    offline: registers.rows
      .filter((row) => !row.last_seen_at || Date.parse(row.last_seen_at) < offlineAfter)
      .filter((row) => row.last_seen_at !== null)
      .map((row) => ({ name: `${row.name} · ${row.point_name}`, lastSeenAt: row.last_seen_at })),
  };
}
