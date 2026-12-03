// Money operations: writing one (the database moves the balances, migration 0016) and reading the journal.
// No "use server": the actions call these.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { sum } from "@/modules/money/access";
import { PLACE_LABELS, type MoneyPlace, type OperationFilters, type OperationKind, type OperationRow, type SystemCategory } from "@/modules/money/types";
import { documentNumber, type DocumentKind } from "@/modules/stock/types";
import { ActionError } from "@/server/context";

type Runner = Pool | PoolClient;

export type NewOperation = {
  kind: OperationKind;
  amount: number;
  opDate: string;
  accountId: string;
  toAccountId?: string | null;
  methodId?: string | null;
  categoryId?: string | null;
  warehouseId?: string | null;
  shiftId?: string | null;
  supplierId?: string | null;
  employeeId?: string | null;
  counterparty?: string | null;
  comment?: string | null;
  documentId?: string | null;
  /** A payment for an order or money given back for it. */
  orderId?: string | null;
  reversesId?: string | null;
  createdBy: string | null;
  createdByName: string;
};

/** Writes the operation; the database checks the rules and moves the balances. */
export async function insertOperation(client: PoolClient, companyId: string, op: NewOperation): Promise<{ id: string; number: number }> {
  const result = await client.query<{ id: string; number: number }>(
    `insert into money_operations (company_id, kind, amount, op_date, account_id, to_account_id, method_id, category_id,
                                   warehouse_id, shift_id, supplier_id, employee_id, counterparty, comment, document_id,
                                   reverses_id, created_by, created_by_name, order_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     returning id, number`,
    [
      companyId,
      op.kind,
      op.amount,
      op.opDate,
      op.accountId,
      op.toAccountId ?? null,
      op.methodId ?? null,
      op.categoryId ?? null,
      op.warehouseId ?? null,
      op.shiftId ?? null,
      op.supplierId ?? null,
      op.employeeId ?? null,
      op.counterparty ?? null,
      op.comment ?? null,
      op.documentId ?? null,
      op.reversesId ?? null,
      op.createdBy,
      op.createdByName,
      op.orderId ?? null,
    ],
  );
  return result.rows[0];
}

/** «Наличные · Магазин на Токтогула», «Расчётный счёт». */
export function placeLabel(place: MoneyPlace, pointName: string | null): string {
  return place === "cash" && pointName ? `Наличные · ${pointName}` : PLACE_LABELS[place];
}

/** Locks the place and checks it holds the amount: a clear message before the database refuses. */
export async function requireBalance(client: PoolClient, companyId: string, accountId: string, amount: number, label: string, unit: string) {
  const result = await client.query<{ balance: string }>(
    "select balance from money_accounts where company_id = $1 and id = $2 for update",
    [companyId, accountId],
  );
  const balance = Number(result.rows[0]?.balance ?? 0);
  if (balance < amount) {
    throw new ActionError(`Не хватает денег: в «${label}» сейчас ${sum(balance)} ${unit}, а нужно ${sum(amount)} ${unit}.`);
  }
}

// ---------------------------------------------------------------------------
// The journal
// ---------------------------------------------------------------------------

export const OPERATIONS_PAGE_SIZE = 50;

/** Who sees which operations: everything, or the cash desks of the user's points and what they wrote. */
export type OperationScope = { full: boolean; points: string[] | null; userId: string };

const FROM_SQL = `
  from money_operations o
  join money_accounts a on a.id = o.account_id and a.company_id = o.company_id
  left join money_accounts ta on ta.id = o.to_account_id and ta.company_id = o.company_id
  left join warehouses w on w.id = a.warehouse_id and w.company_id = o.company_id
  left join warehouses tw on tw.id = ta.warehouse_id and tw.company_id = o.company_id
  left join payment_methods pm on pm.id = o.method_id and pm.company_id = o.company_id
  left join money_categories c on c.id = o.category_id and c.company_id = o.company_id
  left join suppliers s on s.id = o.supplier_id and s.company_id = o.company_id
  left join stock_documents d on d.id = o.document_id and d.company_id = o.company_id
  left join money_operations ro on ro.id = o.reverses_id and ro.company_id = o.company_id
  left join money_operations co on co.reverses_id = o.id and co.company_id = o.company_id`;

function journalWhere(companyId: string, filters: OperationFilters, scope: OperationScope, withKind: boolean) {
  const params: unknown[] = [companyId];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where = ["o.company_id = $1"];
  if (!scope.full) {
    const points = add(scope.points);
    where.push(`((a.kind = 'cash' and (${points}::uuid[] is null or a.warehouse_id = any(${points}::uuid[])))
             or (ta.kind = 'cash' and (${points}::uuid[] is null or ta.warehouse_id = any(${points}::uuid[])))
             or o.created_by = ${add(scope.userId)})`);
  }
  if (withKind && filters.kind) where.push(`o.kind = ${add(filters.kind)}`);
  if (filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
    const ref = add(`${filters.month}-01`);
    where.push(`o.op_date >= ${ref}::date and o.op_date < (${ref}::date + interval '1 month')`);
  }
  if (filters.pay?.startsWith("cash:")) {
    const ref = add(filters.pay.slice(5));
    where.push(`((a.kind = 'cash' and a.warehouse_id = ${ref}::uuid) or (ta.kind = 'cash' and ta.warehouse_id = ${ref}::uuid))`);
  } else if (filters.pay?.startsWith("method:")) {
    where.push(`o.method_id = ${add(filters.pay.slice(7))}::uuid`);
  }
  if (filters.categoryId) where.push(`o.category_id = ${add(filters.categoryId)}::uuid`);
  const query = (filters.query ?? "").trim();
  if (query) {
    const text = add(`%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
    const parts = [
      `o.comment ilike ${text}`,
      `o.counterparty ilike ${text}`,
      `s.name ilike ${text}`,
      `c.name ilike ${text}`,
      `pm.name ilike ${text}`,
    ];
    const digits = query.replace(/[\s ]/g, "").replace(",", ".");
    if (/^\d+(\.\d{1,2})?$/.test(digits)) {
      parts.push(`o.amount = ${add(Number(digits))}`);
      if (/^\d{1,9}$/.test(digits)) parts.push(`o.number = ${add(Number(digits))}`);
    }
    where.push(`(${parts.join(" or ")})`);
  }
  return { where: where.join(" and "), params, add };
}

type JournalDbRow = {
  id: string;
  number: number;
  kind: OperationKind;
  amount: string;
  op_date: string;
  created_at: string;
  place: MoneyPlace;
  point_name: string | null;
  to_place: MoneyPlace | null;
  to_point_name: string | null;
  method_name: string | null;
  category_name: string | null;
  system_key: SystemCategory | null;
  supplier_id: string | null;
  supplier_name: string | null;
  counterparty: string | null;
  comment: string | null;
  document_id: string | null;
  document_kind: DocumentKind | null;
  document_number: number | null;
  created_by_name: string;
  reverses_number: number | null;
  cancelled_by_number: number | null;
};

const SELECT_SQL = `
  select o.id, o.number, o.kind, o.amount, to_char(o.op_date, 'YYYY-MM-DD') as op_date, o.created_at,
         a.kind as place, w.name as point_name, ta.kind as to_place, tw.name as to_point_name,
         pm.name as method_name, c.name as category_name, c.system_key,
         o.supplier_id, s.name as supplier_name, o.counterparty, o.comment,
         o.document_id, d.kind as document_kind, d.number as document_number,
         o.created_by_name, ro.number as reverses_number, co.number as cancelled_by_number`;

function mapRow(row: JournalDbRow): OperationRow {
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    amount: Number(row.amount),
    opDate: row.op_date,
    createdAt: row.created_at,
    place: row.place,
    pointName: row.point_name,
    toPlace: row.to_place,
    toPointName: row.to_point_name,
    methodName: row.method_name,
    categoryName: row.category_name,
    systemKey: row.system_key,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    counterparty: row.counterparty,
    comment: row.comment,
    documentId: row.document_id,
    documentLabel: row.document_kind && row.document_number ? documentNumber(row.document_kind, row.document_number) : null,
    createdByName: row.created_by_name,
    reversesNumber: row.reverses_number,
    cancelledByNumber: row.cancelled_by_number,
  };
}

export type JournalTotals = { income: number; expense: number; transfers: number };

/** A page of the journal (newest first), the total count and the sums over all the pages. */
export async function listOperations(
  companyId: string,
  filters: OperationFilters,
  scope: OperationScope,
  page: number,
): Promise<{ items: OperationRow[]; total: number; totals: JournalTotals }> {
  const pool = getPool();
  const list = journalWhere(companyId, filters, scope, true);
  const offset = list.add(Math.max(0, page - 1) * OPERATIONS_PAGE_SIZE);
  const limit = list.add(OPERATIONS_PAGE_SIZE);
  const counted = journalWhere(companyId, filters, scope, false);
  const [rows, totals] = await Promise.all([
    pool.query<JournalDbRow & { total: number }>(
      `${SELECT_SQL}, count(*) over ()::int as total
       ${FROM_SQL}
       where ${list.where}
       order by o.op_date desc, o.number desc
       offset ${offset} limit ${limit}`,
      list.params,
    ),
    pool.query<{ income: string | null; expense: string | null; transfers: string | null }>(
      `select
         sum(o.amount * case when o.reverses_id is null then 1 else -1 end)
           filter (where o.kind = 'in' and c.system_key is distinct from 'opening') as income,
         sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where o.kind = 'out') as expense,
         sum(o.amount * case when o.reverses_id is null then 1 else -1 end) filter (where o.kind = 'transfer') as transfers
       ${FROM_SQL}
       where ${counted.where}`,
      counted.params,
    ),
  ]);
  const t = totals.rows[0];
  return {
    items: rows.rows.map(mapRow),
    total: rows.rows[0]?.total ?? 0,
    totals: { income: Number(t?.income ?? 0), expense: Number(t?.expense ?? 0), transfers: Number(t?.transfers ?? 0) },
  };
}

/** Every operation of the filter for the Excel file (at most 20 000). */
export async function exportOperations(companyId: string, filters: OperationFilters, scope: OperationScope): Promise<OperationRow[]> {
  const list = journalWhere(companyId, filters, scope, true);
  const result = await getPool().query<JournalDbRow>(
    `${SELECT_SQL}
     ${FROM_SQL}
     where ${list.where}
     order by o.op_date desc, o.number desc
     limit 20000`,
    list.params,
  );
  return result.rows.map(mapRow);
}

/** The latest operations the user may see. */
export async function recentOperations(companyId: string, scope: OperationScope, limit = 5): Promise<OperationRow[]> {
  const list = journalWhere(companyId, {}, scope, false);
  const result = await getPool().query<JournalDbRow>(
    `${SELECT_SQL}
     ${FROM_SQL}
     where ${list.where}
     order by o.created_at desc, o.number desc
     limit ${list.add(limit)}`,
    list.params,
  );
  return result.rows.map(mapRow);
}

/** One operation with what the cancel needs. */
export async function readOperation(runner: Runner, companyId: string, id: string, lock = false) {
  const result = await runner.query<{
    id: string;
    number: number;
    kind: OperationKind;
    amount: string;
    op_date: string;
    account_id: string;
    to_account_id: string | null;
    method_id: string | null;
    category_id: string | null;
    warehouse_id: string | null;
    supplier_id: string | null;
    employee_id: string | null;
    counterparty: string | null;
    document_id: string | null;
    order_id: string | null;
    reverses_id: string | null;
    created_by: string | null;
    cancelled: boolean;
  }>(
    `select o.id, o.number, o.kind, o.amount, to_char(o.op_date, 'YYYY-MM-DD') as op_date, o.account_id, o.to_account_id,
            o.method_id, o.category_id, o.warehouse_id, o.supplier_id, o.employee_id, o.counterparty, o.document_id,
            o.order_id, o.reverses_id, o.created_by,
            exists (select 1 from money_operations r where r.company_id = o.company_id and r.reverses_id = o.id) as cancelled
     from money_operations o
     where o.company_id = $1 and o.id = $2
     ${lock ? "for update" : ""}`,
    [companyId, id],
  );
  const row = result.rows[0];
  return row ? { ...row, amount: Number(row.amount) } : null;
}
