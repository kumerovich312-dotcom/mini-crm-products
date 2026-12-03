// «Итоги месяца»: what came in and went out in a month, by category, by payment method and by place.
// Transfers between own places and opening balances are not income or expense; a cancelled
// operation and its reverse row cancel each other out.

import { getPool } from "@/lib/db/pool";
import type { MonthReport, MoneyPlace, ReportLine } from "@/modules/money/types";

/** "2026-12" → the months a report can show: from the first operation (or this month) to this one. */
export async function reportMonths(companyId: string, currentMonth: string): Promise<string[]> {
  const result = await getPool().query<{ first: string | null }>(
    "select to_char(min(op_date), 'YYYY-MM') as first from money_operations where company_id = $1",
    [companyId],
  );
  const first = result.rows[0]?.first && result.rows[0].first < currentMonth ? result.rows[0].first : currentMonth;
  const months: string[] = [];
  let [year, month] = first.split("-").map(Number);
  for (let guard = 0; guard < 240; guard += 1) {
    const value = `${year}-${String(month).padStart(2, "0")}`;
    months.push(value);
    if (value >= currentMonth) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months.reverse();
}

export async function monthReport(companyId: string, month: string): Promise<MonthReport> {
  const pool = getPool();
  const from = `${month}-01`;
  const params = [companyId, from];
  const base = `
    from money_operations o
    join money_accounts a on a.id = o.account_id and a.company_id = o.company_id
    left join payment_methods pm on pm.id = o.method_id and pm.company_id = o.company_id
    left join money_categories c on c.id = o.category_id and c.company_id = o.company_id
    where o.company_id = $1 and o.op_date >= $2::date and o.op_date < ($2::date + interval '1 month')`;
  const signed = "o.amount * case when o.reverses_id is null then 1 else -1 end";
  const counted = "o.kind <> 'transfer' and c.system_key is distinct from 'opening'";

  const [totals, byCategory, byMethod, byPlace] = await Promise.all([
    pool.query<{ income: string | null; expense: string | null; transfers: string | null; supplier: string | null }>(
      `select sum(${signed}) filter (where o.kind = 'in' and c.system_key is distinct from 'opening') as income,
              sum(${signed}) filter (where o.kind = 'out') as expense,
              sum(${signed}) filter (where o.kind = 'transfer') as transfers,
              sum(${signed}) filter (where c.system_key = 'supplier_payment') as supplier
       ${base}`,
      params,
    ),
    pool.query<{ kind: "in" | "out"; id: string; name: string; amount: string }>(
      `select o.kind, c.id, c.name, sum(${signed}) as amount
       ${base} and ${counted}
       group by o.kind, c.id, c.name
       having sum(${signed}) <> 0
       order by sum(${signed}) desc`,
      params,
    ),
    pool.query<{ kind: "in" | "out"; id: string; name: string; place: MoneyPlace; amount: string }>(
      `select o.kind, pm.id, pm.name, pm.place, sum(${signed}) as amount
       ${base} and ${counted}
       group by o.kind, pm.id, pm.name, pm.place
       having sum(${signed}) <> 0
       order by sum(${signed}) desc`,
      params,
    ),
    pool.query<{ kind: "in" | "out"; place: MoneyPlace; amount: string }>(
      `select o.kind, a.kind as place, sum(${signed}) as amount
       ${base} and ${counted}
       group by o.kind, a.kind`,
      params,
    ),
  ]);

  const lines = (rows: Array<{ kind: "in" | "out"; id: string; name: string; place?: MoneyPlace; amount: string }>, kind: "in" | "out") =>
    rows
      .filter((row) => row.kind === kind)
      .map((row): ReportLine => ({ key: row.id, name: row.name, ...(row.place ? { place: row.place } : {}), amount: Number(row.amount) }));
  const places = (kind: "in" | "out") => {
    const result: Record<MoneyPlace, number> = { cash: 0, cashless: 0, bank: 0 };
    for (const row of byPlace.rows) if (row.kind === kind) result[row.place] = Number(row.amount);
    return result;
  };
  const t = totals.rows[0];
  return {
    month,
    income: Number(t?.income ?? 0),
    expense: Number(t?.expense ?? 0),
    transfers: Number(t?.transfers ?? 0),
    supplierPayments: Number(t?.supplier ?? 0),
    incomeByCategory: lines(byCategory.rows, "in"),
    expenseByCategory: lines(byCategory.rows, "out"),
    incomeByMethod: lines(byMethod.rows, "in"),
    expenseByMethod: lines(byMethod.rows, "out"),
    incomeByPlace: places("in"),
    expenseByPlace: places("out"),
  };
}
