// Cash shifts: what happened at a cash desk during its shift. Server-only reads.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import type { ShiftSummary } from "@/modules/money/types";

type Runner = Pool | PoolClient;

export type OpenShiftRow = {
  id: string;
  openedAt: string;
  openedByName: string;
  openingCounted: number;
};

export async function readOpenShift(runner: Runner, companyId: string, accountId: string, lock = false): Promise<OpenShiftRow | null> {
  const result = await runner.query<{ id: string; opened_at: string; opened_by_name: string; opening_counted: string }>(
    `select id, opened_at, opened_by_name, opening_counted
     from cash_shifts
     where company_id = $1 and account_id = $2 and closed_at is null
     ${lock ? "for update" : ""}`,
    [companyId, accountId],
  );
  const row = result.rows[0];
  return row ? { id: row.id, openedAt: row.opened_at, openedByName: row.opened_by_name, openingCounted: Number(row.opening_counted) } : null;
}

/**
 * The shift of a cash desk as the closing dialog shows it: what was in the desk at opening, приход and
 * расход in cash, transfers, card and MKassa taken at the point (not in the desk), and what must be there now.
 */
export async function shiftSummary(
  runner: Runner,
  companyId: string,
  desk: { accountId: string | null; warehouseName: string; balance: number },
  shift: OpenShiftRow | null,
): Promise<ShiftSummary> {
  const empty: ShiftSummary = {
    shiftId: shift?.id ?? null,
    warehouseName: desk.warehouseName,
    openedAt: shift?.openedAt ?? null,
    openedByName: shift?.openedByName ?? null,
    expected: desk.balance,
    openingCounted: shift?.openingCounted ?? desk.balance,
    cashIn: { count: 0, amount: 0 },
    cashOut: { count: 0, amount: 0 },
    transfersOut: 0,
    transfersIn: 0,
    cashless: [],
  };
  if (!shift || !desk.accountId) return empty;

  const [totals, cashless] = await Promise.all([
    runner.query<{
      in_count: number;
      in_amount: string;
      out_count: number;
      out_amount: string;
      transfers_out: string;
      transfers_in: string;
    }>(
      `with o as (
         select *, case when reverses_id is null then 1 else -1 end as sg
         from money_operations
         where company_id = $1 and shift_id = $3
       )
       select
         count(*) filter (where account_id = $2 and kind = 'in' and reverses_id is null)::int as in_count,
         coalesce(sum(amount * sg) filter (where account_id = $2 and kind = 'in'), 0) as in_amount,
         count(*) filter (where account_id = $2 and kind = 'out' and reverses_id is null)::int as out_count,
         coalesce(sum(amount * sg) filter (where account_id = $2 and kind = 'out'), 0) as out_amount,
         coalesce(sum(amount * sg) filter (where account_id = $2 and kind = 'transfer'), 0) as transfers_out,
         coalesce(sum(amount * sg) filter (where to_account_id = $2), 0) as transfers_in
       from o`,
      [companyId, desk.accountId, shift.id],
    ),
    runner.query<{ name: string; amount: string }>(
      `select pm.name, sum(o.amount * case when o.reverses_id is null then 1 else -1 end) as amount
       from money_operations o
       join payment_methods pm on pm.id = o.method_id and pm.company_id = o.company_id
       where o.company_id = $1 and o.shift_id = $3 and o.account_id <> $2 and o.kind = 'in'
       group by pm.name
       having sum(o.amount * case when o.reverses_id is null then 1 else -1 end) <> 0
       order by 2 desc`,
      [companyId, desk.accountId, shift.id],
    ),
  ]);
  const t = totals.rows[0];
  return {
    ...empty,
    cashIn: { count: t.in_count, amount: Number(t.in_amount) },
    cashOut: { count: t.out_count, amount: Number(t.out_amount) },
    transfersOut: Number(t.transfers_out),
    transfersIn: Number(t.transfers_in),
    cashless: cashless.rows.map((row) => ({ name: row.name, amount: Number(row.amount) })),
  };
}

/** Closed shifts of a cash desk, newest first: for its history. */
export async function closedShifts(companyId: string, accountId: string, limit = 30) {
  const result = await getPool().query<{
    id: string;
    opened_at: string;
    opened_by_name: string;
    closed_at: string;
    closed_by_name: string;
    opening_counted: string;
    closing_expected: string;
    closing_counted: string;
    comment: string | null;
  }>(
    `select id, opened_at, opened_by_name, closed_at, closed_by_name, opening_counted, closing_expected, closing_counted, comment
     from cash_shifts
     where company_id = $1 and account_id = $2 and closed_at is not null
     order by closed_at desc
     limit $3`,
    [companyId, accountId, limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    openedAt: row.opened_at,
    openedByName: row.opened_by_name,
    closedAt: row.closed_at,
    closedByName: row.closed_by_name,
    openingCounted: Number(row.opening_counted),
    closingExpected: Number(row.closing_expected),
    closingCounted: Number(row.closing_counted),
    comment: row.comment,
  }));
}
