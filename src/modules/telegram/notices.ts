import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { APP_TIME_ZONE, todayInAppZone } from "@/lib/dates";
import { currencyLabel, formatAmount } from "@/lib/money";
import { appUrl, html, isTelegramConfigured, type InlineButton } from "@/lib/telegram";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import { variantAxisOrder } from "@/modules/stock/documents";
import { companyChats } from "@/modules/telegram/links";
import { queueTelegram } from "@/modules/telegram/send";
import type { JobSchedule } from "@/server/jobs";

// What the bot tells staff by itself: a new online order, a cash shortage on closing a shift, goods
// running low (mornings) and the day's totals (evenings). Each goes to the chats whose switch is on
// and whose employee may see it; a message is queued in the transaction of the change behind it.

const LOW_STOCK_FROM_HOUR = 9;
const LOW_STOCK_UNTIL_HOUR = 12;
const DAY_SUMMARY_FROM_HOUR = 21;
const LOW_STOCK_LINES = 8;

const dayFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: APP_TIME_ZONE });
const hourFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: APP_TIME_ZONE });

function hourInAppZone(now = new Date()) {
  return Number(hourFormat.format(now));
}

/** 1 позиция, 2 позиции, 5 позиций. */
function plural(count: number, one: string, few: string, many: string) {
  const tens = count % 100;
  const last = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

function quantity(value: number) {
  return formatAmount(Math.round(value * 1000) / 1000);
}

function openButton(text: string, path: string): InlineButton[] {
  const url = appUrl(path);
  return url ? [{ text, url }] : [];
}

/** «🛒 Новый заказ»: to the order's manager and, for an order without one, to everyone who takes orders. */
export async function noticeNewOrder(
  client: PoolClient,
  order: {
    companyId: string;
    orderId: string;
    numberText: string;
    channelLabel: string;
    customerName: string;
    customerPhone: string | null;
    items: Array<{ name: string; label: string | null; quantity: number }>;
    total: number;
    unit: string;
    deliveryLabel: string;
    pointName: string;
    managerId: string | null;
    actorUserId: string | null;
  },
) {
  if (!isTelegramConfigured()) return;
  const chats = await companyChats(order.companyId, "orders", client);
  const items = order.items
    .slice(0, 6)
    .map((item) => `${html(item.name)}${item.label ? ` ${html(item.label)}` : ""} · ${quantity(item.quantity)} шт`)
    .join(", ");
  const more = order.items.length > 6 ? ` и ещё ${order.items.length - 6}` : "";
  const text = [
    `🛒 <b>Новый заказ № ${html(order.numberText)}</b> · ${html(order.channelLabel)}`,
    [html(order.customerName), order.customerPhone ? html(order.customerPhone) : null].filter(Boolean).join(", "),
    `${items}${more}`,
    `${formatAmount(order.total)} ${html(order.unit)} · ${html(order.deliveryLabel.toLowerCase())} · ${html(order.pointName)}`,
  ].join("\n");
  for (const chat of chats) {
    if (chat.actor.userId === order.actorUserId) continue;
    if (order.managerId && order.managerId !== chat.actor.userId) continue;
    const buttons: InlineButton[] = [];
    if (chat.permissions.includes("orders.manage")) buttons.push({ text: "✅ Подтвердить", callback_data: `oc:${order.orderId}` });
    buttons.push(...openButton("🔗 Открыть", `/dashboard/orders/${order.orderId}`));
    await queueTelegram(
      { companyId: order.companyId, chatId: chat.chatId, text, buttons: buttons.length ? [buttons] : [], dedupeKey: `order:${order.orderId}:${chat.linkId}` },
      client,
    );
  }
}

/** «💸 Недостача кассы»: to the point's people and to those without a point (the whole business). */
export async function noticeCashShortage(
  client: PoolClient,
  shift: { companyId: string; shiftId: string; warehouseId: string | null; pointName: string | null; shortage: number; unit: string; closedBy: string; actorUserId: string },
) {
  if (!isTelegramConfigured() || shift.shortage <= 0) return;
  const chats = await companyChats(shift.companyId, "cash_shortage", client);
  const text = `💸 <b>Недостача кассы ${formatAmount(shift.shortage)} ${html(shift.unit)}</b>\nСмена «${html(shift.pointName ?? "Касса")}» закрыта: ${html(shift.closedBy)}`;
  for (const chat of chats) {
    if (chat.actor.userId === shift.actorUserId) continue;
    if (chat.warehouseId && shift.warehouseId && chat.warehouseId !== shift.warehouseId) continue;
    await queueTelegram(
      { companyId: shift.companyId, chatId: chat.chatId, text, dedupeKey: `shortage:${shift.shiftId}:${chat.linkId}` },
      client,
    );
  }
}

type LowLine = { product_id: string; name: string; options: Record<string, string> | null; stock: string; minimum: string | null; label?: string };

/**
 * Goods running low at a point (or in all points for someone without one): a variant at or below its
 * minimum while the product is there; for a product with no minimums, 1–3 pieces in all — the rule of
 * «Остатки», counted at the point.
 */
export async function lowStockLines(companyId: string, warehouseId: string | null, limit = LOW_STOCK_LINES) {
  const result = await getPool().query<LowLine & { total: string }>(
    `with stock as (
       select v.id as variant_id, v.product_id, v.options, v.is_active,
              ${warehouseId ? "coalesce(b.quantity, 0)" : "v.stock"} as quantity
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       ${warehouseId ? "left join stock_balances b on b.company_id = v.company_id and b.variant_id = v.id and b.warehouse_id = $2" : ""}
       where v.company_id = $1 and p.status = 'active'
     ),
     products_here as (
       select product_id, sum(quantity) as total from stock group by product_id having sum(quantity) > 0
     ),
     with_minimum as (
       select s.product_id, s.options, s.quantity as stock, m.quantity as minimum
       from stock s
       join products_here h on h.product_id = s.product_id
       join stock_minimums m on m.company_id = $1 and m.variant_id = s.variant_id
       where m.quantity > 0 and s.quantity <= m.quantity and (s.is_active or s.options = '{}'::jsonb)
     ),
     without_minimum as (
       select h.product_id, null::jsonb as options, h.total as stock, null::numeric as minimum
       from products_here h
       where h.total <= 3
         and not exists (
           select 1 from stock_minimums m join product_variants v on v.id = m.variant_id and v.company_id = m.company_id
           where m.company_id = $1 and v.product_id = h.product_id
         )
     ),
     found as (select * from with_minimum union all select * from without_minimum)
     select f.product_id, p.name, f.options, f.stock, f.minimum, count(*) over () as total
     from found f join products p on p.id = f.product_id and p.company_id = $1
     order by f.stock, p.name
     limit ${Math.max(1, Math.min(Math.trunc(limit), 100))}`,
    warehouseId ? [companyId, warehouseId] : [companyId],
  );
  const axes = await variantAxisOrder(companyId);
  const lines = result.rows.map((row) => ({ ...row, label: row.options ? variantLabel(row.options, axes) : "" }));
  return { lines, total: Number(result.rows[0]?.total ?? 0) };
}

export function lowLineText(line: LowLine) {
  const options = line.label ?? (line.options ? Object.values(line.options).filter(Boolean).join(" / ") : "");
  const minimum = line.minimum === null ? "" : ` (мин. ${quantity(Number(line.minimum))})`;
  return `${html(line.name)}${options ? ` ${html(options)}` : ""} — ${quantity(Number(line.stock))}${minimum}`;
}

async function queueLowStock(now: Date) {
  const hour = hourInAppZone(now);
  if (hour < LOW_STOCK_FROM_HOUR || hour >= LOW_STOCK_UNTIL_HOUR) return;
  const date = todayInAppZone(now);
  const companies = await getPool().query<{ company_id: string }>(
    "select distinct company_id from telegram_links where notify_low_stock",
  );
  for (const { company_id: companyId } of companies.rows) {
    const chats = await companyChats(companyId, "low_stock");
    const sent = await getPool().query<{ dedupe_key: string }>(
      "select dedupe_key from jobs where company_id = $1 and kind = 'telegram.send' and dedupe_key like $2",
      [companyId, `low_stock:${date}:%`],
    );
    const done = new Set(sent.rows.map((row) => row.dedupe_key));
    const points = new Map<string, string>();
    for (const chat of chats) {
      const key = `low_stock:${date}:${chat.linkId}`;
      if (done.has(key)) continue;
      const low = await lowStockLines(companyId, chat.warehouseId);
      if (low.total === 0) continue;
      let place = "все точки";
      if (chat.warehouseId) {
        if (!points.has(chat.warehouseId)) {
          const point = await getPool().query<{ name: string }>("select name from warehouses where company_id = $1 and id = $2", [companyId, chat.warehouseId]);
          points.set(chat.warehouseId, point.rows[0]?.name ?? "своя точка");
        }
        place = points.get(chat.warehouseId)!;
      }
      const text = [
        `⚠️ <b>Мало товара — ${html(place)}</b>`,
        `${low.total} ${plural(low.total, "позиция", "позиции", "позиций")} на минимуме или ниже:`,
        ...low.lines.map(lowLineText),
        low.total > low.lines.length ? `…и ещё ${low.total - low.lines.length}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      const buttons: InlineButton[] = [{ text: "📋 Весь список", callback_data: "low" }, ...openButton("🔗 Открыть в CRM", "/dashboard/stock?stock=low")];
      await queueTelegram({ companyId, chatId: chat.chatId, text, buttons: [buttons], dedupeKey: key });
    }
  }
}

/** The day's figures for «Итоги дня»: what left the points, what came back, the money taken. */
export async function dayFigures(companyId: string, date: string) {
  const pool = getPool();
  const [sales, returns, money] = await Promise.all([
    pool.query<{ checks: string; orders: string; revenue: string | null; cost: string | null; total: string | null }>(
      `with sold as (
         select o.id, o.channel, o.total, o.discount, o.items_total
         from stock_documents d join orders o on o.id = d.order_id and o.company_id = d.company_id
         where d.company_id = $1 and d.kind = 'sale' and d.status = 'posted' and d.doc_date = $2::date
       )
       select count(*) filter (where s.channel = 'shop') as checks,
              count(*) filter (where s.channel <> 'shop') as orders,
              (select sum(total) from sold) as total,
              sum(l.revenue) as revenue, sum(l.cost) as cost
       from sold s
       left join lateral (
         select sum(round(i.amount - case when s.items_total > 0 then s.discount * i.amount / s.items_total else 0 end, 2)) as revenue,
                sum(i.quantity * coalesce(i.unit_cost, 0)) as cost
         from order_items i where i.company_id = $1 and i.order_id = s.id
       ) l on true`,
      [companyId, date],
    ),
    pool.query<{ count: string; amount: string | null }>(
      `select count(*), sum(r.amount) as amount
       from order_returns r join stock_documents d on d.id = r.stock_document_id and d.company_id = r.company_id
       where r.company_id = $1 and d.status = 'posted' and d.doc_date = $2::date`,
      [companyId, date],
    ),
    pool.query<{ name: string; amount: string }>(
      `select m.name, sum(o.amount * case when o.reverses_id is null then 1 else -1 end) as amount
       from money_operations o join payment_methods m on m.id = o.method_id and m.company_id = o.company_id
       where o.company_id = $1 and o.kind = 'in' and o.order_id is not null and o.op_date = $2::date
       group by m.name, m.sort_order
       having sum(o.amount * case when o.reverses_id is null then 1 else -1 end) <> 0
       order by m.sort_order, m.name`,
      [companyId, date],
    ),
  ]);
  const row = sales.rows[0];
  return {
    total: Number(row?.total ?? 0),
    checks: Number(row?.checks ?? 0),
    orders: Number(row?.orders ?? 0),
    profit: Number(row?.revenue ?? 0) - Number(row?.cost ?? 0),
    returnsCount: Number(returns.rows[0]?.count ?? 0),
    returnsAmount: Number(returns.rows[0]?.amount ?? 0),
    money: money.rows.map((item) => ({ name: item.name, amount: Number(item.amount) })),
  };
}

async function queueDaySummary(now: Date) {
  if (hourInAppZone(now) < DAY_SUMMARY_FROM_HOUR) return;
  const date = todayInAppZone(now);
  const companies = await getPool().query<{ company_id: string; currency: string }>(
    `select distinct l.company_id, c.currency from telegram_links l join companies c on c.id = l.company_id
     where l.notify_day_summary`,
  );
  for (const { company_id: companyId, currency } of companies.rows) {
    const sent = await getPool().query<{ dedupe_key: string }>(
      "select dedupe_key from jobs where company_id = $1 and kind = 'telegram.send' and dedupe_key like $2",
      [companyId, `day_summary:${date}:%`],
    );
    const done = new Set(sent.rows.map((row) => row.dedupe_key));
    const chats = (await companyChats(companyId, "day_summary")).filter((chat) => !done.has(`day_summary:${date}:${chat.linkId}`));
    if (chats.length === 0) continue;
    const day = await dayFigures(companyId, date);
    const unit = currencyLabel(currency);
    const text = [
      `📊 <b>Итоги дня, ${dayFormat.format(now)}</b>`,
      `Выручка ${formatAmount(day.total)} ${html(unit)} · ${day.checks} ${plural(day.checks, "чек", "чека", "чеков")}, ${day.orders} ${plural(day.orders, "заказ", "заказа", "заказов")}`,
      `Прибыль на проданном ≈ ${formatAmount(Math.round(day.profit))}`,
      day.money.length ? `Оплаты: ${day.money.map((item) => `${html(item.name)} ${formatAmount(item.amount)}`).join(", ")}` : "Оплат не было",
      day.returnsCount ? `Возвраты: ${day.returnsCount} на ${formatAmount(day.returnsAmount)}` : null,
    ]
      .filter(Boolean)
      .join("\n");
    const buttons = openButton("🔗 Итоги месяца", "/dashboard/money/report");
    for (const chat of chats) {
      await queueTelegram({ companyId, chatId: chat.chatId, text, buttons: buttons.length ? [buttons] : [], dedupeKey: `day_summary:${date}:${chat.linkId}` });
    }
  }
}

export const TELEGRAM_SCHEDULES: JobSchedule[] = [
  { name: "telegram.low_stock", everySeconds: 300, run: () => (isTelegramConfigured() ? queueLowStock(new Date()) : Promise.resolve()) },
  { name: "telegram.day_summary", everySeconds: 300, run: () => (isTelegramConfigured() ? queueDaySummary(new Date()) : Promise.resolve()) },
  {
    name: "telegram.cleanup",
    everySeconds: 3600,
    run: async () => {
      await getPool().query("delete from telegram_requests where created_at < now() - interval '14 days'");
      await getPool().query("delete from telegram_link_codes where expires_at < now() - interval '30 days'");
    },
  },
];
