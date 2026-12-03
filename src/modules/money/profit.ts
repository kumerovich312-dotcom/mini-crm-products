// «Итоги месяца» → «Прибыль»: what the business earned on what it sold in a month (a P&L), next to
// «Деньги» (cash flow). Reads the books of orders, stock and money; writes nothing.
//
//   выручка      — orders whose goods left a point in the month (a posted «Продажа»), minus goods
//                  brought back in the month (a posted «Возврат от покупателя» of an order);
//                  a sale on credit is revenue already; plus «Выручка магазина» entered by hand in
//                  «Операции» with no order (its cost is unknown);
//   себестоимость — what the sold pieces cost when they left (order_items.unit_cost), minus the cost
//                  of pieces brought back;
//   расходы      — money paid out, except paying suppliers (goods lie in stock until sold) and money
//                  given back to customers (already in the returns); salary — by payouts;
//   списания     — goods written off and found short by a count, at cost (a surplus lowers it);
//   прочие доходы — money that came in not for goods: a cash surplus, own categories.

import { getPool } from "@/lib/db/pool";
import { CHANNEL_LABELS, type OrderChannel } from "@/modules/orders/types";
import type { ProfitLine, ProfitReport } from "@/modules/money/types";

const SIGNED = "o.amount * case when o.reverses_id is null then 1 else -1 end";
const NOT_EXPENSE = ["supplier_payment", "sale_refund"];
const NOT_INCOME = ["sale", "opening", "supplier_refund"];

/** Sales and returns of the month line by line: + sold, − brought back. */
const LINES = `
  with sold as (
    select o.id, o.channel, o.warehouse_id, o.total, o.discount, o.items_total
    from stock_documents d
    join orders o on o.id = d.order_id and o.company_id = d.company_id
    where d.company_id = $1 and d.kind = 'sale' and d.status = 'posted'
      and d.doc_date >= $2::date and d.doc_date < ($2::date + interval '1 month')
  ),
  returned as (
    select r.id, r.amount, o.channel, o.warehouse_id
    from order_returns r
    join stock_documents d on d.id = r.stock_document_id and d.company_id = r.company_id
    join orders o on o.id = r.order_id and o.company_id = r.company_id
    where r.company_id = $1 and d.status = 'posted'
      and d.doc_date >= $2::date and d.doc_date < ($2::date + interval '1 month')
  ),
  lines as (
    select s.channel, s.warehouse_id, i.variant_id, i.name, i.variant_label as label, i.quantity as qty,
           round(i.amount - case when s.items_total > 0 then s.discount * i.amount / s.items_total else 0 end, 2) as revenue,
           i.quantity * coalesce(i.unit_cost, 0) as cost,
           i.unit_cost is null as no_cost,
           true as is_sale
    from sold s
    join order_items i on i.order_id = s.id and i.company_id = $1
    union all
    select r.channel, r.warehouse_id, i.variant_id, i.name, i.variant_label, -ri.quantity, -ri.amount,
           -ri.quantity * coalesce(i.unit_cost, 0), i.unit_cost is null, false
    from returned r
    join order_return_items ri on ri.return_id = r.id and ri.company_id = $1
    join order_items i on i.id = ri.order_item_id and i.company_id = $1
  )`;

/** To kopecks; −0 → 0. */
const round = (value: number) => Math.round(value * 100) / 100 || 0;

export async function profitReport(companyId: string, month: string): Promise<ProfitReport> {
  const pool = getPool();
  const params = [companyId, `${month}-01`];

  const [totals, places, goods, noCost, money, losses, manual] = await Promise.all([
    pool.query<{
      sales: string | null;
      sales_count: string;
      returns: string | null;
      returns_count: string;
      cost: string | null;
    }>(
      `${LINES}
       select (select sum(total) from sold) as sales,
              (select count(*) from sold) as sales_count,
              (select sum(amount) from returned) as returns,
              (select count(*) from returned) as returns_count,
              (select sum(cost) from lines) as cost`,
      params,
    ),
    // By point for the tills, all online orders together: revenue, its cost, how many sales.
    pool.query<{
      key: string;
      name: string | null;
      channels: OrderChannel[] | null;
      revenue: string;
      cost: string;
      count: string;
    }>(
      `${LINES},
       money as (
         select case when channel = 'shop' then warehouse_id::text else 'online' end as key, channel, total as revenue, 1 as n from sold
         union all
         select case when channel = 'shop' then warehouse_id::text else 'online' end, channel, -amount, 0 from returned
       ),
       costs as (
         select case when channel = 'shop' then warehouse_id::text else 'online' end as key, sum(cost) as cost from lines group by 1
       )
       select m.key, w.name,
              array_agg(distinct m.channel) filter (where m.channel <> 'shop') as channels,
              sum(m.revenue) as revenue, coalesce(max(c.cost), 0) as cost, sum(m.n) as count
       from money m
       left join costs c on c.key = m.key
       left join warehouses w on m.key <> 'online' and w.id::text = m.key and w.company_id = $1
       group by m.key, w.name
       order by sum(m.revenue) desc`,
      params,
    ),
    pool.query<{
      id: string;
      name: string;
      qty: string;
      revenue: string;
      cost: string;
      no_cost: boolean;
    }>(
      `${LINES}
       select p.id, p.name, sum(l.qty) as qty, sum(l.revenue) as revenue, sum(l.cost) as cost, bool_or(l.no_cost) as no_cost
       from lines l
       join product_variants v on v.id = l.variant_id and v.company_id = $1
       join products p on p.id = v.product_id and p.company_id = $1
       group by p.id, p.name
       having sum(l.revenue) <> 0 or sum(l.qty) <> 0
       order by sum(l.revenue) - sum(l.cost) desc
       limit 10`,
      params,
    ),
    pool.query<{
      id: string;
      name: string;
      label: string | null;
      qty: string;
      revenue: string;
      lines: string;
    }>(
      `${LINES}
       select l.variant_id as id, min(l.name) as name, min(l.label) as label,
              sum(l.qty) as qty, sum(l.revenue) as revenue, count(*) as lines
       from lines l
       where l.is_sale and l.no_cost
       group by l.variant_id
       order by sum(l.revenue) desc`,
      params,
    ),
    pool.query<{
      kind: "in" | "out";
      id: string;
      name: string;
      amount: string;
    }>(
      `select o.kind, c.id, c.name, sum(${SIGNED}) as amount
       from money_operations o
       join money_categories c on c.id = o.category_id and c.company_id = o.company_id
       where o.company_id = $1 and o.op_date >= $2::date and o.op_date < ($2::date + interval '1 month')
         and ((o.kind = 'out' and coalesce(c.system_key, '') <> all($3::text[]))
           or (o.kind = 'in' and coalesce(c.system_key, '') <> all($4::text[])))
       group by o.kind, c.id, c.name
       having sum(${SIGNED}) <> 0
       order by sum(${SIGNED}) desc`,
      [...params, NOT_EXPENSE, NOT_INCOME],
    ),
    pool.query<{ kind: "writeoff" | "count"; amount: string }>(
      `select d.kind, sum(-m.quantity * coalesce(m.unit_cost, 0)) as amount
       from stock_documents d
       join stock_movements m on m.document_id = d.id and m.company_id = d.company_id and not m.is_reversal
       where d.company_id = $1 and d.status = 'posted' and d.kind in ('writeoff', 'count')
         and d.doc_date >= $2::date and d.doc_date < ($2::date + interval '1 month')
       group by d.kind`,
      params,
    ),
    // Revenue entered by hand: «Выручка магазина» with no order behind it.
    pool.query<{ amount: string | null; count: string }>(
      `select sum(${SIGNED}) as amount, count(*) filter (where o.reverses_id is null) - count(*) filter (where o.reverses_id is not null) as count
       from money_operations o
       join money_categories c on c.id = o.category_id and c.company_id = o.company_id
       where o.company_id = $1 and o.kind = 'in' and c.system_key = 'sale' and o.order_id is null
         and o.op_date >= $2::date and o.op_date < ($2::date + interval '1 month')`,
      params,
    ),
  ]);

  const t = totals.rows[0];
  const sales = round(Number(t?.sales ?? 0));
  const returns = round(Number(t?.returns ?? 0));
  const manualSales = round(Number(manual.rows[0]?.amount ?? 0));
  const revenue = round(sales + manualSales - returns);
  const cost = round(Number(t?.cost ?? 0));
  const gross = round(revenue - cost);

  const lines = (kind: "in" | "out"): ProfitLine[] =>
    money.rows
      .filter((row) => row.kind === kind)
      .map((row) => ({
        key: row.id,
        name: row.name,
        amount: round(Number(row.amount)),
      }));
  const expenseLines = lines("out");
  const otherIncomeLines = lines("in");
  const expenses = round(expenseLines.reduce((total, line) => total + line.amount, 0));
  const otherIncome = round(otherIncomeLines.reduce((total, line) => total + line.amount, 0));

  const lossNames = {
    writeoff: "Списания",
    count: "Пересчёт: недостачи и излишки",
  } as const;
  const lossLines: ProfitLine[] = losses.rows
    .map((row) => ({
      key: row.kind,
      name: lossNames[row.kind],
      amount: round(Number(row.amount)),
    }))
    .filter((line) => line.amount !== 0)
    .sort((a, b) => (a.key === "writeoff" ? -1 : b.key === "writeoff" ? 1 : 0));
  const lossTotal = round(lossLines.reduce((total, line) => total + line.amount, 0));

  return {
    month,
    sales,
    salesCount: Number(t?.sales_count ?? 0),
    returns,
    returnsCount: Number(t?.returns_count ?? 0),
    manualSales,
    manualSalesCount: Number(manual.rows[0]?.count ?? 0),
    revenue,
    cost,
    gross,
    expenses,
    expenseLines,
    losses: lossTotal,
    lossLines,
    otherIncome,
    otherIncomeLines,
    profit: round(gross - expenses - lossTotal + otherIncome),
    noCost: {
      lines: noCost.rows.reduce((total, row) => total + Number(row.lines), 0),
      revenue: round(noCost.rows.reduce((total, row) => total + Number(row.revenue), 0)),
      items: noCost.rows.slice(0, 50).map((row) => ({
        key: row.id,
        name: row.name,
        label: row.label,
        quantity: Number(row.qty),
        revenue: round(Number(row.revenue)),
      })),
      more: Math.max(0, noCost.rows.length - 50),
    },
    byPlace: [
      ...places.rows.map((row) => {
        const placeRevenue = round(Number(row.revenue));
        return {
          key: row.key,
          name: row.key === "online" ? "Онлайн-заказы" : (row.name ?? "Точка"),
          note: row.key === "online" ? (row.channels ?? []).map((channel) => CHANNEL_LABELS[channel]).join(", ") : "касса",
          revenue: placeRevenue,
          gross: round(placeRevenue - Number(row.cost)) as number | null,
          count: Number(row.count),
        };
      }),
      ...(manualSales !== 0
        ? [
            {
              key: "manual",
              name: "Выручка без чеков",
              note: "внесена в «Операциях»",
              revenue: manualSales,
              gross: null,
              count: Number(manual.rows[0]?.count ?? 0),
            },
          ]
        : []),
    ],
    topGoods: goods.rows.map((row) => {
      const goodsRevenue = round(Number(row.revenue));
      return {
        key: row.id,
        name: row.name,
        quantity: Number(row.qty),
        revenue: goodsRevenue,
        gross: round(goodsRevenue - Number(row.cost)),
        noCost: row.no_cost,
      };
    }),
  };
}
