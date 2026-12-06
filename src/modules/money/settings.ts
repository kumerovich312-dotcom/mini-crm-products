// Payment methods and categories: server-only reads.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import type { MoneyCategory, PaymentMethod, SystemCategory } from "@/modules/money/types";

type Runner = Pool | PoolClient;

export async function listMethods(companyId: string, runner: Runner = getPool()): Promise<PaymentMethod[]> {
  const result = await runner.query<{
    id: string;
    name: string;
    place: PaymentMethod["place"];
    income_only: boolean;
    hidden: boolean;
    for_till: boolean;
    sort_order: number;
    operations: number;
  }>(
    `select m.id, m.name, m.place, m.income_only, m.hidden_at is not null as hidden, m.for_till, m.sort_order,
            (select count(*)::int from money_operations o where o.company_id = m.company_id and o.method_id = m.id and o.reverses_id is null) as operations
     from payment_methods m
     where m.company_id = $1
     order by case m.place when 'cash' then 0 when 'cashless' then 1 else 2 end, m.hidden_at is not null, m.sort_order, m.name`,
    [companyId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    place: row.place,
    incomeOnly: row.income_only,
    hidden: row.hidden,
    forTill: row.for_till,
    sortOrder: row.sort_order,
    operations: row.operations,
  }));
}

export async function listMoneyCategories(companyId: string, runner: Runner = getPool()): Promise<MoneyCategory[]> {
  const result = await runner.query<{
    id: string;
    direction: "in" | "out";
    name: string;
    system_key: SystemCategory | null;
    hidden: boolean;
    sort_order: number;
    operations: number;
  }>(
    `select c.id, c.direction, c.name, c.system_key, c.hidden_at is not null as hidden, c.sort_order,
            (select count(*)::int from money_operations o where o.company_id = c.company_id and o.category_id = c.id and o.reverses_id is null) as operations
     from money_categories c
     where c.company_id = $1
     order by c.direction, c.hidden_at is not null, c.sort_order, c.name`,
    [companyId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    direction: row.direction,
    name: row.name,
    systemKey: row.system_key,
    hidden: row.hidden,
    sortOrder: row.sort_order,
    operations: row.operations,
  }));
}

/** The id of a system category (they exist in every company, see money_seed_company). */
export async function systemCategoryId(runner: Runner, companyId: string, key: SystemCategory): Promise<string> {
  const result = await runner.query<{ id: string }>(
    "select id from money_categories where company_id = $1 and system_key = $2",
    [companyId, key],
  );
  if (!result.rows[0]) throw new Error(`System category ${key} is missing for company ${companyId}`);
  return result.rows[0].id;
}

/** The «Наличные» method. */
export async function cashMethodId(runner: Runner, companyId: string): Promise<string> {
  const result = await runner.query<{ id: string }>("select id from payment_methods where company_id = $1 and place = 'cash'", [companyId]);
  if (!result.rows[0]) throw new Error(`Cash method is missing for company ${companyId}`);
  return result.rows[0].id;
}
