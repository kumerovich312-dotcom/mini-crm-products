// Places of money: the cash desks of the points, cashless and the bank account. Server-only reads and
// the creation of a cash desk on its first use. Balances change only by operations (migration 0016).

import type { Pool, PoolClient } from "pg";

import { APP_TIME_ZONE } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import type { CashDesk, MoneyPlace, PlaceSummary } from "@/modules/money/types";

type Runner = Pool | PoolClient;

/**
 * Every operation as the change it made to each place: one row for приход or расход, two for a transfer.
 * A reverse operation changes the balance the other way. `opening` marks «Начальный остаток» (not a payment).
 * `incoming` is the side of the account: a reversal of an expense lowers «ушло», not raises «пришло».
 * `$1` is the company.
 */
export const MOVES_SQL = `
  select o.id, o.account_id, o.amount
           * case when o.reverses_id is null then 1 else -1 end
           * case when o.kind = 'in' then 1 else -1 end as delta,
         o.created_at, o.op_date, o.kind, o.method_id, o.shift_id,
         coalesce(c.system_key = 'opening', false) as opening,
         o.kind = 'in' as incoming
  from money_operations o
  left join money_categories c on c.id = o.category_id and c.company_id = o.company_id
  where o.company_id = $1
  union all
  select o.id, o.to_account_id, o.amount * case when o.reverses_id is null then 1 else -1 end,
         o.created_at, o.op_date, o.kind, o.method_id, o.shift_id, false, true
  from money_operations o
  where o.company_id = $1 and o.kind = 'transfer'`;

/** The cash desk of a point; created (empty) on its first use. */
export async function ensureDesk(
  client: PoolClient,
  companyId: string,
  warehouseId: string,
): Promise<{ id: string; balance: number; shiftsEnabled: boolean }> {
  await client.query(
    `insert into money_accounts (company_id, kind, warehouse_id) values ($1, 'cash', $2) on conflict do nothing`,
    [companyId, warehouseId],
  );
  const result = await client.query<{ id: string; balance: string; shifts_enabled: boolean }>(
    `select id, balance, shifts_enabled from money_accounts where company_id = $1 and kind = 'cash' and warehouse_id = $2`,
    [companyId, warehouseId],
  );
  const row = result.rows[0];
  return { id: row.id, balance: Number(row.balance), shiftsEnabled: row.shifts_enabled };
}

/** The cashless place or the bank account (every company has them, see money_seed_company). */
export async function placeAccount(runner: Runner, companyId: string, place: "cashless" | "bank"): Promise<{ id: string; balance: number }> {
  let result = await runner.query<{ id: string; balance: string }>(
    "select id, balance from money_accounts where company_id = $1 and kind = $2",
    [companyId, place],
  );
  if (!result.rows[0]) {
    await runner.query("insert into money_accounts (company_id, kind) values ($1, $2) on conflict do nothing", [companyId, place]);
    result = await runner.query<{ id: string; balance: string }>(
      "select id, balance from money_accounts where company_id = $1 and kind = $2",
      [companyId, place],
    );
  }
  return { id: result.rows[0].id, balance: Number(result.rows[0].balance) };
}

export type AccountInfo = {
  id: string;
  kind: MoneyPlace;
  warehouseId: string | null;
  warehouseName: string | null;
  archived: boolean;
  balance: number;
  shiftsEnabled: boolean;
};

export async function getAccount(runner: Runner, companyId: string, id: string): Promise<AccountInfo | null> {
  const result = await runner.query<{
    id: string;
    kind: MoneyPlace;
    warehouse_id: string | null;
    warehouse_name: string | null;
    archived: boolean;
    balance: string;
    shifts_enabled: boolean;
  }>(
    `select a.id, a.kind, a.warehouse_id, w.name as warehouse_name, coalesce(w.archived_at is not null, false) as archived,
            a.balance, a.shifts_enabled
     from money_accounts a
     left join warehouses w on w.company_id = a.company_id and w.id = a.warehouse_id
     where a.company_id = $1 and a.id = $2`,
    [companyId, id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    archived: row.archived,
    balance: Number(row.balance),
    shiftsEnabled: row.shifts_enabled,
  };
}

/** The open shift of a cash desk, if any. */
export async function openShiftOf(runner: Runner, companyId: string, accountId: string): Promise<{ id: string } | null> {
  const result = await runner.query<{ id: string }>(
    "select id from cash_shifts where company_id = $1 and account_id = $2 and closed_at is null",
    [companyId, accountId],
  );
  return result.rows[0] ?? null;
}

/**
 * Cash desks of the points: active points, and archived ones that still hold money.
 * `points` limits them to the user's own point; `today` is the shop's date.
 */
export async function listDesks(companyId: string, today: string, points: string[] | null): Promise<CashDesk[]> {
  const result = await getPool().query<{
    warehouse_id: string;
    warehouse_name: string;
    archived: boolean;
    account_id: string | null;
    balance: string | null;
    shifts_enabled: boolean | null;
    shift_id: string | null;
    opened_at: string | null;
    opened_by_name: string | null;
    opening_counted: string | null;
    last_closed_at: string | null;
    last_closed_by: string | null;
    last_difference: string | null;
    today_in: string | null;
    today_out: string | null;
  }>(
    `with moves as (${MOVES_SQL}),
     today as (
       select account_id,
              sum(delta) filter (where incoming) as today_in,
              -sum(delta) filter (where not incoming) as today_out
       from moves
       where (created_at at time zone $2)::date = $3::date and not opening
       group by account_id
     )
     select w.id as warehouse_id, w.name as warehouse_name, w.archived_at is not null as archived,
            a.id as account_id, a.balance, a.shifts_enabled,
            s.id as shift_id, s.opened_at, s.opened_by_name, s.opening_counted,
            ls.closed_at as last_closed_at, ls.closed_by_name as last_closed_by,
            ls.closing_counted - ls.closing_expected as last_difference,
            t.today_in, t.today_out
     from warehouses w
     left join money_accounts a on a.company_id = w.company_id and a.kind = 'cash' and a.warehouse_id = w.id
     left join cash_shifts s on s.account_id = a.id and s.closed_at is null
     left join lateral (
       select closed_at, closed_by_name, closing_counted, closing_expected
       from cash_shifts
       where account_id = a.id and closed_at is not null
       order by closed_at desc
       limit 1
     ) ls on true
     left join today t on t.account_id = a.id
     where w.company_id = $1
       and (w.archived_at is null or coalesce(a.balance, 0) > 0)
       and ($4::uuid[] is null or w.id = any($4::uuid[]))
     order by w.archived_at is not null, w.sort_order, w.name`,
    [companyId, APP_TIME_ZONE, today, points],
  );
  return result.rows.map((row) => ({
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    archived: row.archived,
    accountId: row.account_id,
    balance: Number(row.balance ?? 0),
    shiftsEnabled: Boolean(row.shifts_enabled),
    openShift: row.shift_id
      ? {
          id: row.shift_id,
          openedAt: row.opened_at!,
          openedByName: row.opened_by_name!,
          openingCounted: Number(row.opening_counted),
        }
      : null,
    lastShift: row.last_closed_at
      ? { closedAt: row.last_closed_at, closedByName: row.last_closed_by ?? "", difference: Number(row.last_difference ?? 0) }
      : null,
    todayIn: Number(row.today_in ?? 0),
    todayOut: Number(row.today_out ?? 0),
  }));
}

/** Cashless and the bank account: balance, today's in and out, cashless приход by method. */
export async function placeSummaries(companyId: string, today: string): Promise<PlaceSummary[]> {
  const pool = getPool();
  const cashless = await placeAccount(pool, companyId, "cashless");
  const bank = await placeAccount(pool, companyId, "bank");
  const [sums, byMethod] = await Promise.all([
    pool.query<{ account_id: string; today_in: string | null; today_out: string | null }>(
      `with moves as (${MOVES_SQL})
       select account_id,
              sum(delta) filter (where incoming) as today_in,
              -sum(delta) filter (where not incoming) as today_out
       from moves
       where account_id = any($4::uuid[]) and (created_at at time zone $2)::date = $3::date and not opening
       group by account_id`,
      [companyId, APP_TIME_ZONE, today, [cashless.id, bank.id]],
    ),
    pool.query<{ account_id: string; name: string; amount: string }>(
      `with moves as (${MOVES_SQL})
       select m.account_id, pm.name, sum(m.delta) as amount
       from moves m
       join payment_methods pm on pm.id = m.method_id and pm.company_id = $1
       where m.account_id = any($4::uuid[]) and m.kind = 'in' and not m.opening and (m.created_at at time zone $2)::date = $3::date
       group by m.account_id, pm.name
       having sum(m.delta) <> 0
       order by sum(m.delta) desc`,
      [companyId, APP_TIME_ZONE, today, [cashless.id, bank.id]],
    ),
  ]);
  return [
    { place: "cashless" as const, account: cashless },
    { place: "bank" as const, account: bank },
  ].map(({ place, account }) => {
    const row = sums.rows.find((item) => item.account_id === account.id);
    return {
      place,
      accountId: account.id,
      balance: account.balance,
      todayIn: Number(row?.today_in ?? 0),
      todayOut: Number(row?.today_out ?? 0),
      todayByMethod: byMethod.rows
        .filter((item) => item.account_id === account.id)
        .map((item) => ({ name: item.name, amount: Number(item.amount) })),
    };
  });
}

/** Money in the cash desk of a point (0 when it has none): a point with money is not archived. */
export async function cashAtPoint(companyId: string, warehouseId: string, runner: Runner = getPool()): Promise<number> {
  const result = await runner.query<{ balance: string }>(
    "select balance from money_accounts where company_id = $1 and kind = 'cash' and warehouse_id = $2",
    [companyId, warehouseId],
  );
  return Number(result.rows[0]?.balance ?? 0);
}

/** What stops a point from going to the archive: money in its cash desk, an open shift. */
export async function deskState(runner: Runner, companyId: string, warehouseId: string): Promise<{ balance: number; shiftOpen: boolean }> {
  const result = await runner.query<{ balance: string; shift_open: boolean }>(
    `select a.balance, exists (select 1 from cash_shifts s where s.account_id = a.id and s.closed_at is null) as shift_open
     from money_accounts a
     where a.company_id = $1 and a.kind = 'cash' and a.warehouse_id = $2`,
    [companyId, warehouseId],
  );
  const row = result.rows[0];
  return { balance: Number(row?.balance ?? 0), shiftOpen: Boolean(row?.shift_open) };
}

/** A point being deleted takes its cash desk with it, if the desk never had an operation or a shift. */
export async function removeUnusedDesk(client: PoolClient, companyId: string, warehouseId: string) {
  await client.query(
    `delete from money_accounts a
     where a.company_id = $1 and a.kind = 'cash' and a.warehouse_id = $2
       and not exists (select 1 from money_operations o where o.company_id = a.company_id and (o.account_id = a.id or o.to_account_id = a.id))
       and not exists (select 1 from cash_shifts s where s.account_id = a.id)`,
    [companyId, warehouseId],
  );
}

/** Today's приход and расход over all places: transfers between own places and opening balances are not counted. */
export async function todayTotals(companyId: string, today: string): Promise<{ income: number; expense: number }> {
  const result = await getPool().query<{ income: string | null; expense: string | null }>(
    `select sum(o.amount * case when o.reverses_id is null then 1 else -1 end)
              filter (where o.kind = 'in' and c.system_key is distinct from 'opening') as income,
            sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where o.kind = 'out') as expense
     from money_operations o
     left join money_categories c on c.id = o.category_id and c.company_id = o.company_id
     where o.company_id = $1 and o.kind <> 'transfer' and (o.created_at at time zone $2)::date = $3::date`,
    [companyId, APP_TIME_ZONE, today],
  );
  return { income: Number(result.rows[0]?.income ?? 0), expense: Number(result.rows[0]?.expense ?? 0) };
}
