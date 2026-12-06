// What the payroll module reads from sales: an employee's own sales for «Процент от своих продаж».
// Own sales — till receipts under the employee's login and online orders where they are the manager
// (orders.manager_id). A sale counts in the month its goods left the point (a posted «Продажа»);
// goods brought back count against the seller of the order in the month of the return.
// Services marked «не считать в проценте продавца» (order_items.in_percent) are left out, both ways.
// No "use server": the payroll module calls it.

import type { Pool, PoolClient } from "pg";

type Runner = Pool | PoolClient;

export type StaffSalesRow = {
  userId: string;
  /** "2026-12" */
  month: string;
  /** shop — till receipts, online — orders, return — goods brought back from their sales. */
  kind: "shop" | "online" | "return";
  count: number;
  /** Goods after all discounts, without delivery. */
  amount: number;
  /** The sum minus the purchase cost, over lines whose cost is known. */
  margin: number;
  /** The sum of the lines without a purchase cost: they are left out of the margin. */
  noCostAmount: number;
};

/** Own sales and returns of these users by month, from `from` to `to` (yyyy-mm-dd, both included). */
export async function staffSales(runner: Runner, companyId: string, userIds: string[], from: string, to: string): Promise<StaffSalesRow[]> {
  if (userIds.length === 0) return [];
  const result = await runner.query<{
    user_id: string;
    month: string;
    kind: StaffSalesRow["kind"];
    count: number;
    amount: number | null;
    margin: number | null;
    no_cost: number | null;
  }>(
    `with sold as (
       select o.id, o.manager_id, o.channel, o.discount, o.items_total, to_char(d.doc_date, 'YYYY-MM') as month
       from stock_documents d
       join orders o on o.id = d.order_id and o.company_id = d.company_id
       where d.company_id = $1 and d.kind = 'sale' and d.status = 'posted' and d.doc_date between $3 and $4
         and o.manager_id = any($2::uuid[])
     ),
     returned as (
       select r.id, o.manager_id, to_char(d.doc_date, 'YYYY-MM') as month
       from order_returns r
       join stock_documents d on d.id = r.stock_document_id and d.company_id = r.company_id
       join orders o on o.id = r.order_id and o.company_id = r.company_id
       where r.company_id = $1 and d.status = 'posted' and d.doc_date between $3 and $4
         and o.manager_id = any($2::uuid[])
     ),
     lines as (
       select s.id, s.manager_id, s.month, case when s.channel = 'shop' then 'shop' else 'online' end as kind,
              round(i.amount - case when s.items_total > 0 then s.discount * i.amount / s.items_total else 0 end, 2) as net,
              i.quantity * i.unit_cost as cost
       from sold s
       join order_items i on i.order_id = s.id and i.company_id = $1 and i.in_percent
       union all
       select r.id, r.manager_id, r.month, 'return', ri.amount, ri.quantity * i.unit_cost
       from returned r
       join order_return_items ri on ri.return_id = r.id and ri.company_id = $1
       join order_items i on i.id = ri.order_item_id and i.company_id = $1 and i.in_percent
     )
     select manager_id as user_id, month, kind, count(distinct id)::int as count, sum(net) as amount,
            coalesce(sum(net - cost) filter (where cost is not null), 0) as margin,
            coalesce(sum(net) filter (where cost is null), 0) as no_cost
     from lines
     group by manager_id, month, kind`,
    [companyId, userIds, from, to],
  );
  return result.rows.map((row) => ({
    userId: row.user_id,
    month: row.month,
    kind: row.kind,
    count: row.count,
    amount: Number(row.amount ?? 0),
    margin: Number(row.margin ?? 0),
    noCostAmount: Number(row.no_cost ?? 0),
  }));
}
