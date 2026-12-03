// SQL shared by the orders and customers reads. No database calls here.

/**
 * Every order that was not cancelled with what it came to: returned goods, money paid and given back,
 * whether the goods left the point (a till sale, or an order sent or handed over) and whether the customer has them
 * (`handed`: a till sale, or handed over; only then an unpaid rest is the customer's debt).
 * What the customer still owes for it: total − returned − (paid − refunded). `$1` is the company.
 */
export const ORDER_TOTALS_SQL = `
  select ord.id as order_id, ord.customer_id, ord.channel, ord.status, ord.total, ord.created_at,
         coalesce(ret.returned, 0) as returned,
         coalesce(pay.paid, 0) as paid,
         coalesce(pay.refunded, 0) as refunded,
         (ord.channel = 'shop' or ord.status in ('shipped', 'handed', 'done')) as delivered,
         (ord.channel = 'shop' or ord.status in ('handed', 'done')) as handed
  from orders ord
  left join lateral (
    select sum(r.amount) as returned
    from order_returns r
    where r.company_id = ord.company_id and r.order_id = ord.id
  ) ret on true
  left join lateral (
    select sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'sale') as paid,
           sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where c.system_key = 'sale_refund') as refunded
    from money_operations o
    join money_categories c on c.id = o.category_id and c.company_id = o.company_id
    where o.company_id = ord.company_id and o.order_id = ord.id
  ) pay on true
  where ord.company_id = $1 and ord.status <> 'cancelled'`;

/** "0231" for online orders, "Т1-0015" for till receipts. */
export function orderNumberText(number: number, registerCode: string | null): string {
  const padded = String(number).padStart(4, "0");
  return registerCode ? `${registerCode}-${padded}` : padded;
}
