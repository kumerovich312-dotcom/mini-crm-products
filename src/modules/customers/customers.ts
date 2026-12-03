// Customers: reads for the list and the card, and the one way other modules create a customer.
// No "use server": the customers, orders and till code call these.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { normalizePhone } from "@/lib/phone";
import type {
  CustomerAddress,
  CustomerFilter,
  CustomerHit,
  CustomerOrderRow,
  CustomerPaymentRow,
  CustomerRow,
  CustomerSource,
  CustomerTask,
} from "@/modules/customers/types";
import { ORDER_TOTALS_SQL, orderNumberText } from "@/modules/orders/sql";
import { ActionError } from "@/server/context";

type Runner = Pool | PoolClient;

/** «Розничный покупатель» of the company (every company has one, migration 0019). */
export async function retailCustomerId(runner: Runner, companyId: string): Promise<string> {
  const result = await runner.query<{ id: string }>("select customers_retail($1) as id", [companyId]);
  return result.rows[0].id;
}

/**
 * The customer with this phone, or a new one. `id` — the id the till gave a new customer while offline:
 * the next sales of that customer carry the same id. An existing card keeps its name.
 */
export async function findOrCreateCustomer(
  client: PoolClient,
  companyId: string,
  input: { id?: string | null; name: string; phone: string | null; source: CustomerSource; createdBy: string | null },
): Promise<{ id: string; created: boolean; name: string }> {
  if (input.id) {
    const byId = await client.query<{ id: string; name: string }>("select id, name from customers where company_id = $1 and id = $2", [
      companyId,
      input.id,
    ]);
    if (byId.rows[0]) return { id: byId.rows[0].id, created: false, name: byId.rows[0].name };
  }
  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (input.phone && !phone) throw new ActionError("Телефон клиента: например 0555 123 456.");
  if (phone) {
    const byPhone = await client.query<{ id: string; name: string }>(
      "select id, name from customers where company_id = $1 and phone = $2",
      [companyId, phone],
    );
    if (byPhone.rows[0]) return { id: byPhone.rows[0].id, created: false, name: byPhone.rows[0].name };
  }
  const name = input.name.trim().replace(/\s+/g, " ").slice(0, 120) || "Клиент";
  const created = await client.query<{ id: string }>(
    `insert into customers (id, company_id, name, phone, source, created_by)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6)
     on conflict (company_id, phone) where phone is not null do update set updated_at = customers.updated_at
     returning id`,
    [input.id ?? null, companyId, name, phone, input.source, input.createdBy],
  );
  return { id: created.rows[0].id, created: true, name };
}

const STATS_SQL = `
  with t as (${ORDER_TOTALS_SQL})
  select customer_id,
         count(*) filter (where delivered)::int as purchases,
         sum(total - returned) filter (where delivered) as spent,
         max(created_at) as last_at,
         sum(case when handed then total - returned - (paid - refunded) else 0 end) as debt,
         count(*) filter (where not delivered)::int as open_orders
  from t
  group by customer_id`;

type StatsRow = { purchases: number | null; spent: string | null; last_at: string | null; debt: string | null; open_orders: number | null };

const stats = (row: StatsRow) => ({
  purchases: row.purchases ?? 0,
  spent: Number(row.spent ?? 0),
  lastAt: row.last_at,
  debt: Math.round(Number(row.debt ?? 0) * 100) / 100,
  openOrders: row.open_orders ?? 0,
});

function searchWhere(query: string, params: unknown[]): string | null {
  const text = query.trim().slice(0, 100);
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  params.push(`%${text.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`);
  const name = `lower(c.name) like $${params.length}`;
  if (digits.length >= 3) {
    params.push(`%${digits.replace(/^0/, "")}%`);
    return `(${name} or c.phone like $${params.length})`;
  }
  return name;
}

export async function listCustomers(
  companyId: string,
  options: { query: string; filter: CustomerFilter; page: number; pageSize: number },
): Promise<{ rows: CustomerRow[]; total: number; counts: Record<CustomerFilter, number>; totalDebt: number }> {
  const params: unknown[] = [companyId];
  const where = ["c.company_id = $1"];
  const search = searchWhere(options.query, params);
  if (search) where.push(search);
  const base = where.join(" and ");
  const filterSql: Record<CustomerFilter, string> = {
    all: "true",
    debt: "coalesce(s.debt, 0) > 0.004",
    vip: "c.vip",
    tasks: "exists (select 1 from customer_tasks k where k.customer_id = c.id and k.company_id = c.company_id and k.done_at is null)",
  };
  const pool = getPool();
  const [rows, counts] = await Promise.all([
    pool.query<
      StatsRow & {
        id: string;
        name: string;
        phone: string | null;
        vip: boolean;
        is_retail: boolean;
        source: CustomerSource | null;
        manager_name: string | null;
      }
    >(
      `with s as (${STATS_SQL})
       select c.id, c.name, c.phone, c.vip, c.is_retail, c.source, s.purchases, s.spent, s.last_at, s.debt, s.open_orders,
              coalesce(nullif(btrim(me.full_name), ''), nullif(btrim(m.full_name), '')) as manager_name
       from customers c
       left join s on s.customer_id = c.id
       left join profiles m on m.user_id = c.manager_id and m.company_id = c.company_id
       left join employees me on me.user_id = c.manager_id and me.company_id = c.company_id
       where ${base} and ${filterSql[options.filter]}
       order by c.is_retail desc, coalesce(s.last_at, c.created_at) desc, c.name
       limit ${options.pageSize} offset ${(options.page - 1) * options.pageSize}`,
      params,
    ),
    pool.query<{ all: number; debt: number; vip: number; tasks: number; total_debt: string | null }>(
      `with s as (${STATS_SQL})
       select count(*)::int as all,
              count(*) filter (where ${filterSql.debt})::int as debt,
              count(*) filter (where c.vip)::int as vip,
              count(*) filter (where ${filterSql.tasks})::int as tasks,
              sum(greatest(coalesce(s.debt, 0), 0)) as total_debt
       from customers c
       left join s on s.customer_id = c.id
       where ${base}`,
      params,
    ),
  ]);
  const c = counts.rows[0];
  return {
    rows: rows.rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      vip: row.vip,
      isRetail: row.is_retail,
      source: row.source,
      managerName: row.manager_name,
      ...stats(row),
    })),
    total: c[options.filter],
    counts: { all: c.all, debt: c.debt, vip: c.vip, tasks: c.tasks },
    totalDebt: Number(c.total_debt ?? 0),
  };
}

async function addressesOf(runner: Runner, companyId: string, customerIds: string[]): Promise<Map<string, CustomerAddress[]>> {
  if (customerIds.length === 0) return new Map();
  const result = await runner.query<{ customer_id: string; id: string; address: string; label: string | null }>(
    `select customer_id, id, address, label from customer_addresses
     where company_id = $1 and customer_id = any($2::uuid[])
     order by sort_order, created_at`,
    [companyId, customerIds],
  );
  const map = new Map<string, CustomerAddress[]>();
  for (const row of result.rows) {
    const list = map.get(row.customer_id) ?? [];
    list.push({ id: row.id, address: row.address, label: row.label });
    map.set(row.customer_id, list);
  }
  return map;
}

/** Customers for a picker: by name or phone, the most recent buyers first. Without a query — the recent ones. */
export async function searchCustomers(companyId: string, query: string, limit = 8): Promise<CustomerHit[]> {
  const params: unknown[] = [companyId];
  const search = searchWhere(query, params);
  const result = await getPool().query<StatsRow & { id: string; name: string; phone: string | null; vip: boolean; is_retail: boolean }>(
    `with s as (${STATS_SQL})
     select c.id, c.name, c.phone, c.vip, c.is_retail, s.purchases, s.spent, s.last_at, s.debt, s.open_orders
     from customers c
     left join s on s.customer_id = c.id
     where c.company_id = $1 and not c.is_retail ${search ? `and ${search}` : ""}
     order by coalesce(s.last_at, c.created_at) desc, c.name
     limit ${limit}`,
    params,
  );
  const addresses = await addressesOf(getPool(), companyId, result.rows.map((row) => row.id));
  return result.rows.map((row) => {
    const s = stats(row);
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      vip: row.vip,
      isRetail: row.is_retail,
      purchases: s.purchases,
      spent: s.spent,
      lastAt: s.lastAt,
      debt: s.debt,
      addresses: addresses.get(row.id) ?? [],
    };
  });
}

export async function customerHit(runner: Runner, companyId: string, id: string): Promise<CustomerHit | null> {
  const result = await runner.query<StatsRow & { id: string; name: string; phone: string | null; vip: boolean; is_retail: boolean }>(
    `with s as (${STATS_SQL})
     select c.id, c.name, c.phone, c.vip, c.is_retail, s.purchases, s.spent, s.last_at, s.debt, s.open_orders
     from customers c
     left join s on s.customer_id = c.id
     where c.company_id = $1 and c.id = $2`,
    [companyId, id],
  );
  const row = result.rows[0];
  if (!row) return null;
  const s = stats(row);
  const addresses = await addressesOf(runner, companyId, [row.id]);
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    vip: row.vip,
    isRetail: row.is_retail,
    purchases: s.purchases,
    spent: s.spent,
    lastAt: s.lastAt,
    debt: s.debt,
    addresses: addresses.get(row.id) ?? [],
  };
}

export type CustomerBase = {
  id: string;
  name: string;
  phone: string | null;
  instagram: string | null;
  telegram: string | null;
  birthday: string | null;
  note: string | null;
  vip: boolean;
  isRetail: boolean;
  source: CustomerSource | null;
  managerId: string | null;
  managerName: string | null;
  createdAt: string;
};

export async function readCustomer(runner: Runner, companyId: string, id: string, lock = false): Promise<CustomerBase | null> {
  const result = await runner.query<{
    id: string;
    name: string;
    phone: string | null;
    instagram: string | null;
    telegram: string | null;
    birthday: string | null;
    note: string | null;
    vip: boolean;
    is_retail: boolean;
    source: CustomerSource | null;
    manager_id: string | null;
    manager_name: string | null;
    created_at: string;
  }>(
    `select c.id, c.name, c.phone, c.instagram, c.telegram, to_char(c.birthday, 'YYYY-MM-DD') as birthday, c.note, c.vip, c.is_retail,
            c.source, c.manager_id, coalesce(nullif(btrim(me.full_name), ''), nullif(btrim(m.full_name), '')) as manager_name, c.created_at
     from customers c
     left join profiles m on m.user_id = c.manager_id and m.company_id = c.company_id
     left join employees me on me.user_id = c.manager_id and me.company_id = c.company_id
     where c.company_id = $1 and c.id = $2
     ${lock ? "for update of c" : ""}`,
    [companyId, id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    instagram: row.instagram,
    telegram: row.telegram,
    birthday: row.birthday,
    note: row.note,
    vip: row.vip,
    isRetail: row.is_retail,
    source: row.source,
    managerId: row.manager_id,
    managerName: row.manager_name,
    createdAt: row.created_at,
  };
}

const ORDERS_IN_CARD = 50;

/** Everything the card shows besides the contacts. */
export async function customerHistory(companyId: string, customerId: string) {
  const pool = getPool();
  const [summary, orders, payments, tasks, addresses] = await Promise.all([
    pool.query<StatsRow>(`with s as (${STATS_SQL}) select * from s where customer_id = $2`, [companyId, customerId]),
    pool.query<{
      id: string;
      number: number;
      code: string | null;
      created_at: string;
      channel: string;
      status: string;
      total: string;
      items: string | null;
      paid: string | null;
      refunded: string | null;
      returned: string | null;
      handed: boolean | null;
      count: number;
    }>(
      `with t as (${ORDER_TOTALS_SQL})
       select o.id, o.number, r.code, o.created_at, o.channel, o.status, o.total,
              (select string_agg(i.name || coalesce(', ' || i.variant_label, ''), '; ' order by i.sort_order)
               from order_items i where i.order_id = o.id and i.company_id = o.company_id) as items,
              t.paid, t.refunded, t.returned, t.handed,
              count(*) over ()::int as count
       from orders o
       left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
       left join t on t.order_id = o.id
       where o.company_id = $1 and o.customer_id = $2
       order by o.created_at desc
       limit ${ORDERS_IN_CARD}`,
      [companyId, customerId],
    ),
    pool.query<{
      id: string;
      number: number;
      op_date: string;
      order_id: string;
      order_number: number;
      code: string | null;
      method: string | null;
      amount: string;
      refund: boolean;
      cancelled: boolean;
    }>(
      `select op.id, op.number, to_char(op.op_date, 'YYYY-MM-DD') as op_date, o.id as order_id, o.number as order_number, r.code,
              pm.name as method, op.amount, op.kind = 'out' as refund,
              exists (select 1 from money_operations x where x.company_id = op.company_id and x.reverses_id = op.id) as cancelled
       from money_operations op
       join orders o on o.id = op.order_id and o.company_id = op.company_id
       left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
       left join payment_methods pm on pm.id = op.method_id and pm.company_id = op.company_id
       where op.company_id = $1 and o.customer_id = $2 and op.reverses_id is null
       order by op.created_at desc
       limit 50`,
      [companyId, customerId],
    ),
    pool.query<{
      id: string;
      text: string;
      due_on: string | null;
      assignee_name: string | null;
      done_at: string | null;
      done_by_name: string | null;
      created_by_name: string;
    }>(
      `select id, text, to_char(due_on, 'YYYY-MM-DD') as due_on, assignee_name, done_at, done_by_name, created_by_name
       from customer_tasks
       where company_id = $1 and customer_id = $2
       order by done_at is not null, coalesce(due_on, '9999-12-31'::date), created_at desc
       limit 50`,
      [companyId, customerId],
    ),
    addressesOf(pool, companyId, [customerId]),
  ]);

  const orderRows: CustomerOrderRow[] = orders.rows.map((row) => {
    const paid = Number(row.paid ?? 0) - Number(row.refunded ?? 0);
    const returned = Number(row.returned ?? 0);
    const total = Number(row.total);
    return {
      id: row.id,
      number: orderNumberText(row.number, row.code),
      isSale: row.channel === "shop",
      date: row.created_at,
      channel: row.channel,
      items: row.items ?? "",
      total,
      status: row.status,
      paid,
      returned,
      due: row.handed ? Math.round((total - returned - paid) * 100) / 100 : 0,
    };
  });
  const paymentRows: CustomerPaymentRow[] = payments.rows.map((row) => ({
    id: row.id,
    number: row.number,
    date: row.op_date,
    orderId: row.order_id,
    orderNumber: orderNumberText(row.order_number, row.code),
    method: row.method,
    amount: Number(row.amount),
    refund: row.refund,
    cancelled: row.cancelled,
  }));
  const taskRows: CustomerTask[] = tasks.rows.map((row) => ({
    id: row.id,
    text: row.text,
    dueOn: row.due_on,
    assigneeName: row.assignee_name,
    doneAt: row.done_at,
    doneByName: row.done_by_name,
    createdByName: row.created_by_name,
  }));
  const s = stats(summary.rows[0] ?? { purchases: 0, spent: "0", last_at: null, debt: "0", open_orders: 0 });
  return {
    stats: { ...s, average: s.purchases > 0 ? Math.round(s.spent / s.purchases) : 0 },
    orders: orderRows,
    ordersTotal: orders.rows[0]?.count ?? 0,
    payments: paymentRows,
    tasks: taskRows,
    addresses: addresses.get(customerId) ?? [],
  };
}

/** People who can be a customer's manager: everyone with access to the company. */
export async function companyPeople(companyId: string): Promise<Array<{ id: string; name: string }>> {
  const result = await getPool().query<{ id: string; name: string }>(
    `select p.user_id as id, coalesce(nullif(btrim(e.full_name), ''), nullif(btrim(p.full_name), ''), u.phone, u.email) as name
     from profiles p
     join users u on u.id = p.user_id
     left join employees e on e.user_id = p.user_id and e.company_id = p.company_id
     where p.company_id = $1 and p.disabled_at is null
     order by 2`,
    [companyId],
  );
  return result.rows.filter((row) => row.name);
}

/** Customers the till keeps for working offline: the recent buyers first, with what they owe. */
export async function tillCustomers(
  companyId: string,
  limit = 3000,
): Promise<Array<{ id: string; name: string; phone: string | null; vip: boolean; purchases: number; lastAt: string | null; debt: number }>> {
  const result = await getPool().query<StatsRow & { id: string; name: string; phone: string | null; vip: boolean }>(
    `with s as (${STATS_SQL})
     select c.id, c.name, c.phone, c.vip, s.purchases, s.spent, s.last_at, s.debt, s.open_orders
     from customers c
     left join s on s.customer_id = c.id
     where c.company_id = $1 and not c.is_retail
     order by coalesce(s.last_at, c.created_at) desc, c.id
     limit ${Math.max(1, Math.min(10_000, Math.floor(limit)))}`,
    [companyId],
  );
  return result.rows.map((row) => {
    const s = stats(row);
    return { id: row.id, name: row.name, phone: row.phone, vip: row.vip, purchases: s.purchases, lastAt: s.lastAt, debt: s.debt };
  });
}
