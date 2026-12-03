// Suppliers and what we owe them. Server-only reads, and the supplier a receipt names
// (the stock module calls ensureSupplierByName() when it saves a receipt or a supplier return).
//
// The debt comes from the database (views supplier_documents and supplier_balances, migration 0016):
// opening debt + posted receipts − supplier returns − payments + money the supplier gave back.
// What is left to pay is spread over the receipts: a payment made «по ПР-0041» closes that receipt
// first; the rest of the money (and returns) closes the oldest debt first.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { PLACE_LABELS, type DueItem, type MoneyPlace, type SupplierCard, type SupplierEvent, type SupplierRow } from "@/modules/money/types";
import { documentNumber, type DocumentKind, type DocumentStatus } from "@/modules/stock/types";
import { recordAudit, type AuditActor } from "@/server/audit";

type Runner = Pool | PoolClient;

const DAY = 24 * 60 * 60 * 1000;

/** "2026-11-24" + 14 → "2026-12-08". */
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY);
}

type Debit = {
  key: string;
  documentId: string | null;
  label: string;
  date: string;
  dueOn: string | null;
  amount: number;
  /** Paid with this receipt named (cancelled payments excluded). */
  linked: number;
};

/**
 * Unpaid part of each debit after `credit` (payments + returns − money back) is spread:
 * first what was paid for a receipt by name, then the rest oldest first.
 */
function spread(debits: Debit[], credit: number, today: string) {
  let left = Math.max(0, credit);
  const covered = new Map<string, number>();
  for (const debit of debits) {
    const own = Math.min(debit.amount, Math.max(0, debit.linked), left);
    covered.set(debit.key, own);
    left -= own;
  }
  const unpaid = new Map<string, number>();
  const due: DueItem[] = [];
  for (const debit of debits) {
    const own = covered.get(debit.key) ?? 0;
    const more = Math.min(debit.amount - own, left);
    left -= more;
    const rest = Math.round((debit.amount - own - more) * 100) / 100;
    unpaid.set(debit.key, rest);
    if (rest > 0) {
      due.push({
        documentId: debit.documentId,
        label: debit.label,
        dueOn: debit.dueOn,
        amount: rest,
        overdue: debit.dueOn !== null && debit.dueOn < today,
      });
    }
  }
  return { unpaid, due };
}

function dueStats(due: DueItem[], today: string) {
  const overdueItems = due.filter((item) => item.overdue);
  const overdue = overdueItems.reduce((total, item) => total + item.amount, 0);
  const lateDays = overdueItems.reduce((max, item) => Math.max(max, item.dueOn ? daysBetween(item.dueOn, today) : 0), 0);
  const upcoming = due.filter((item) => !item.overdue && item.dueOn);
  const next = upcoming.sort((a, b) => (a.dueOn! < b.dueOn! ? -1 : 1))[0];
  const nextDue = next
    ? { date: next.dueOn!, amount: upcoming.filter((item) => item.dueOn === next.dueOn).reduce((total, item) => total + item.amount, 0) }
    : null;
  return { overdue: Math.round(overdue * 100) / 100, lateDays, nextDue };
}

type BalanceRow = {
  id: string;
  name: string;
  phone: string | null;
  archived: boolean;
  payment_days: number | null;
  opening_debt: string;
  opening_on: string;
  received: string;
  returned: string;
  paid: string;
  refunded: string;
  debt: string;
  receipts: number;
  last_on: string | null;
};

async function debitsOf(runner: Runner, companyId: string, suppliers: BalanceRow[]): Promise<Map<string, Debit[]>> {
  const map = new Map<string, Debit[]>();
  for (const supplier of suppliers) {
    const opening = Number(supplier.opening_debt);
    // One rule for every debt: due on its date plus the supplier's отсрочка.
    const dueOn = supplier.payment_days === null ? supplier.opening_on : addDays(supplier.opening_on, supplier.payment_days);
    map.set(
      supplier.id,
      opening > 0 ? [{ key: "opening", documentId: null, label: "Начальный долг", date: supplier.opening_on, dueOn, amount: opening, linked: 0 }] : [],
    );
  }
  if (suppliers.length === 0) return map;
  const ids = suppliers.map((supplier) => supplier.id);
  const [result, linked] = await Promise.all([
    runner.query<{ supplier_id: string; document_id: string; number: number; doc_date: string; amount: string }>(
      `select supplier_id, document_id, number, to_char(doc_date, 'YYYY-MM-DD') as doc_date, amount
       from supplier_documents
       where company_id = $1 and kind = 'receipt' and supplier_id = any($2::uuid[]) and amount > 0
       order by doc_date, number`,
      [companyId, ids],
    ),
    // A reverse row keeps the document, so the signed sum is what is still paid for it.
    runner.query<{ document_id: string; paid: string }>(
      `select o.document_id, sum(o.amount * case when o.reverses_id is null then 1 else -1 end) as paid
       from money_operations o
       join money_categories c on c.id = o.category_id and c.company_id = o.company_id
       where o.company_id = $1 and o.supplier_id = any($2::uuid[]) and o.document_id is not null
         and c.system_key = 'supplier_payment'
       group by o.document_id`,
      [companyId, ids],
    ),
  ]);
  const paidFor = new Map(linked.rows.map((row) => [row.document_id, Number(row.paid)]));
  const days = new Map(suppliers.map((supplier) => [supplier.id, supplier.payment_days]));
  for (const row of result.rows) {
    const payDays = days.get(row.supplier_id) ?? null;
    map.get(row.supplier_id)?.push({
      key: row.document_id,
      documentId: row.document_id,
      label: documentNumber("receipt", row.number),
      date: row.doc_date,
      dueOn: payDays === null ? row.doc_date : addDays(row.doc_date, payDays),
      amount: Number(row.amount),
      linked: paidFor.get(row.document_id) ?? 0,
    });
  }
  return map;
}

const BALANCE_SELECT = `
  select s.id, s.name, s.phone, s.archived_at is not null as archived, s.payment_days,
         s.opening_debt, to_char(coalesce(s.opening_debt_on, (s.created_at at time zone 'UTC')::date), 'YYYY-MM-DD') as opening_on,
         b.received, b.returned, b.paid, b.refunded, b.debt,
         coalesce(r.receipts, 0) as receipts, to_char(r.last_on, 'YYYY-MM-DD') as last_on
  from suppliers s
  join supplier_balances b on b.company_id = s.company_id and b.supplier_id = s.id
  left join lateral (
    select count(*)::int as receipts, max(sd.doc_date) as last_on
    from supplier_documents sd
    where sd.company_id = s.company_id and sd.supplier_id = s.id and sd.kind = 'receipt'
  ) r on true`;

function toRow(row: BalanceRow, debits: Debit[], today: string): SupplierRow {
  const credit = Number(row.returned) + Number(row.paid) - Number(row.refunded);
  const debt = Number(row.debt);
  const { due } = spread(debits, credit, today);
  const stats = debt > 0 ? dueStats(due, today) : { overdue: 0, lateDays: 0, nextDue: null };
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    archived: row.archived,
    receipts: row.receipts,
    lastReceiptOn: row.last_on,
    received: Number(row.opening_debt) + Number(row.received),
    paid: credit,
    debt,
    overdue: Math.min(stats.overdue, Math.max(debt, 0)),
    nextDue: stats.nextDue,
    lateDays: stats.lateDays,
  };
}

/** Every supplier with the debt, what is overdue and the next payment date; the ones we owe first. */
export async function listSuppliers(companyId: string, today: string): Promise<SupplierRow[]> {
  const pool = getPool();
  const result = await pool.query<BalanceRow>(
    `${BALANCE_SELECT}
     where s.company_id = $1
     order by s.archived_at is not null, b.debt > 0 desc, b.debt desc, s.name`,
    [companyId],
  );
  const debits = await debitsOf(pool, companyId, result.rows.filter((row) => Number(row.debt) > 0));
  return result.rows.map((row) => toRow(row, debits.get(row.id) ?? [], today));
}

/** What the company owes all suppliers together (the side menu shows it). */
export async function totalSupplierDebt(companyId: string, runner: Runner = getPool()): Promise<number> {
  const result = await runner.query<{ debt: string | null }>(
    "select sum(debt) filter (where debt > 0) as debt from supplier_balances where company_id = $1",
    [companyId],
  );
  return Number(result.rows[0]?.debt ?? 0);
}

export async function getSupplier(runner: Runner, companyId: string, id: string, lock = false): Promise<SupplierCard | null> {
  const result = await runner.query<{
    id: string;
    name: string;
    phone: string | null;
    contact: string | null;
    payment_days: number | null;
    details: string | null;
    comment: string | null;
    opening_debt: string;
    opening_debt_on: string | null;
    archived: boolean;
    created_at: string;
  }>(
    `select id, name, phone, contact, payment_days, details, comment, opening_debt,
            to_char(opening_debt_on, 'YYYY-MM-DD') as opening_debt_on, archived_at is not null as archived, created_at
     from suppliers
     where company_id = $1 and id = $2
     ${lock ? "for update" : ""}`,
    [companyId, id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    contact: row.contact,
    paymentDays: row.payment_days,
    details: row.details,
    comment: row.comment,
    openingDebt: Number(row.opening_debt),
    openingDebtOn: row.opening_debt_on,
    archived: row.archived,
    createdAt: row.created_at,
  };
}

/** One supplier's debt and what is left to pay, oldest first. */
export async function supplierDebt(runner: Runner, companyId: string, supplierId: string, today: string) {
  const result = await runner.query<BalanceRow>(`${BALANCE_SELECT} where s.company_id = $1 and s.id = $2`, [companyId, supplierId]);
  const row = result.rows[0];
  if (!row) return null;
  const debits = (await debitsOf(runner, companyId, [row])).get(row.id) ?? [];
  const credit = Number(row.returned) + Number(row.paid) - Number(row.refunded);
  const { due, unpaid } = spread(debits, credit, today);
  const debt = Number(row.debt);
  return { row: toRow(row, debits, today), debt, due: debt > 0 ? due : [], unpaid };
}

/** «Расчёты»: goods in and back, money out and back, with the debt after each, newest first. */
export async function supplierEvents(companyId: string, supplierId: string, today: string): Promise<{ events: SupplierEvent[]; due: DueItem[] }> {
  const pool = getPool();
  const state = await supplierDebt(pool, companyId, supplierId, today);
  if (!state) return { events: [], due: [] };
  const card = await getSupplier(pool, companyId, supplierId);
  const [docs, money] = await Promise.all([
    pool.query<{ document_id: string; kind: DocumentKind; number: number; doc_date: string; posted_at: string; amount: string }>(
      `select document_id, kind, number, to_char(doc_date, 'YYYY-MM-DD') as doc_date, posted_at, amount
       from supplier_documents
       where company_id = $1 and supplier_id = $2`,
      [companyId, supplierId],
    ),
    pool.query<{
      id: string;
      number: number;
      kind: "in" | "out";
      amount: string;
      op_date: string;
      created_at: string;
      reverses_number: number | null;
      cancelled_by_number: number | null;
      method_name: string | null;
      place: MoneyPlace;
      point_name: string | null;
      comment: string | null;
      document_kind: DocumentKind | null;
      document_number: number | null;
    }>(
      `select o.id, o.number, o.kind, o.amount, to_char(o.op_date, 'YYYY-MM-DD') as op_date, o.created_at,
              ro.number as reverses_number, co.number as cancelled_by_number,
              pm.name as method_name, a.kind as place, w.name as point_name, o.comment,
              d.kind as document_kind, d.number as document_number
       from money_operations o
       join money_categories c on c.id = o.category_id and c.company_id = o.company_id
       join money_accounts a on a.id = o.account_id and a.company_id = o.company_id
       left join warehouses w on w.id = a.warehouse_id and w.company_id = o.company_id
       left join payment_methods pm on pm.id = o.method_id and pm.company_id = o.company_id
       left join money_operations ro on ro.id = o.reverses_id and ro.company_id = o.company_id
       left join money_operations co on co.reverses_id = o.id and co.company_id = o.company_id
       left join stock_documents d on d.id = o.document_id and d.company_id = o.company_id
       where o.company_id = $1 and o.supplier_id = $2 and c.system_key in ('supplier_payment', 'supplier_refund')`,
      [companyId, supplierId],
    ),
  ]);

  type Draft = Omit<SupplierEvent, "debtAfter"> & { order: number; at: string };
  const drafts: Draft[] = [];
  if (card && card.openingDebt > 0) {
    const date = card.openingDebtOn ?? card.createdAt.slice(0, 10);
    drafts.push({
      key: "opening",
      date,
      type: "opening",
      label: "Начальный долг",
      documentId: null,
      operationNumber: null,
      methodName: null,
      comment: "был до начала учёта",
      change: card.openingDebt,
      dueOn: date,
      unpaid: state.unpaid.get("opening") ?? null,
      order: 0,
      at: "",
    });
  }
  const payDays = card?.paymentDays ?? null;
  for (const doc of docs.rows) {
    const receipt = doc.kind === "receipt";
    drafts.push({
      key: doc.document_id,
      date: doc.doc_date,
      type: receipt ? "receipt" : "return",
      label: `${receipt ? "Приёмка" : "Возврат поставщику"} ${documentNumber(doc.kind, doc.number)}`,
      documentId: doc.document_id,
      operationNumber: null,
      methodName: null,
      comment: null,
      change: receipt ? Number(doc.amount) : -Number(doc.amount),
      dueOn: receipt ? (payDays === null ? doc.doc_date : addDays(doc.doc_date, payDays)) : null,
      unpaid: receipt ? (state.unpaid.get(doc.document_id) ?? null) : null,
      order: 1,
      at: doc.posted_at,
    });
  }
  for (const op of money.rows) {
    const refund = op.kind === "in";
    const sign = op.reverses_number === null ? 1 : -1;
    const where = op.place === "cash" && op.point_name ? `наличные, ${op.point_name}` : (op.method_name ?? PLACE_LABELS[op.place]).toLowerCase();
    const about = op.document_kind && op.document_number ? `за ${documentNumber(op.document_kind, op.document_number)}` : null;
    drafts.push({
      key: op.id,
      date: op.op_date,
      type: refund ? "refund" : "payment",
      label:
        op.reverses_number !== null
          ? `Отмена ${refund ? "возврата денег" : "оплаты"} № ${String(op.reverses_number).padStart(4, "0")}`
          : refund
            ? "Поставщик вернул деньги"
            : "Оплата",
      documentId: null,
      operationNumber: op.number,
      methodName: where,
      comment: [about, op.comment, op.cancelled_by_number !== null ? "отменена" : null].filter(Boolean).join(" · ") || null,
      change: (refund ? 1 : -1) * sign * Number(op.amount),
      dueOn: null,
      unpaid: null,
      order: 2,
      at: op.created_at,
    });
  }
  drafts.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.order !== b.order ? a.order - b.order : a.at < b.at ? -1 : 1));
  let debt = 0;
  const events: SupplierEvent[] = drafts.map((draft) => {
    debt = Math.round((debt + draft.change) * 100) / 100;
    const event: SupplierEvent & { order?: number; at?: string } = { ...draft, debtAfter: debt };
    delete event.order;
    delete event.at;
    return event;
  });
  return { events: events.reverse(), due: state.due };
}

/** Receipts and returns of the supplier, any status, newest first. */
export async function supplierDocuments(companyId: string, supplierId: string) {
  const result = await getPool().query<{
    id: string;
    kind: DocumentKind;
    number: number;
    status: DocumentStatus;
    doc_date: string;
    warehouse_name: string;
    amount: string | null;
    supplier_doc: string | null;
  }>(
    `select d.id, d.kind, d.number, d.status, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date, w.name as warehouse_name,
            coalesce(sd.amount, case when d.kind = 'receipt' then (
              select round(sum((coalesce(l.quantity, 0) - l.defect) * coalesce(l.price, 0)), 2)
              from stock_document_lines l where l.document_id = d.id and l.company_id = d.company_id
            ) end) as amount,
            d.supplier_doc
     from stock_documents d
     join warehouses w on w.id = d.warehouse_id and w.company_id = d.company_id
     left join supplier_documents sd on sd.document_id = d.id and sd.company_id = d.company_id
     where d.company_id = $1 and d.supplier_id = $2
     order by d.doc_date desc, d.created_at desc
     limit 300`,
    [companyId, supplierId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    label: documentNumber(row.kind, row.number),
    kind: row.kind,
    status: row.status,
    docDate: row.doc_date,
    warehouseName: row.warehouse_name,
    amount: row.amount === null ? null : Number(row.amount),
    supplierDoc: row.supplier_doc,
  }));
}

/** Names for the «Поставщик» field of receipts: active suppliers first. */
export async function supplierNames(companyId: string): Promise<string[]> {
  const result = await getPool().query<{ name: string }>(
    "select name from suppliers where company_id = $1 and archived_at is null order by name limit 1000",
    [companyId],
  );
  return result.rows.map((row) => row.name);
}

/**
 * The supplier a receipt or a supplier return names: found by name (case aside), or added.
 * Runs in the document's transaction; a new supplier is written to the action log there too.
 */
export async function ensureSupplierByName(
  client: PoolClient,
  actor: AuditActor,
  name: string,
  from: string,
): Promise<{ id: string; name: string }> {
  const found = await client.query<{ id: string; name: string }>(
    "select id, name from suppliers where company_id = $1 and lower(name) = lower($2)",
    [actor.companyId, name],
  );
  if (found.rows[0]) return found.rows[0];
  const inserted = await client.query<{ id: string; name: string }>(
    `insert into suppliers (company_id, name, created_by) values ($1, $2, $3)
     on conflict (company_id, lower(name)) do nothing
     returning id, name`,
    [actor.companyId, name, actor.userId],
  );
  if (!inserted.rows[0]) {
    const again = await client.query<{ id: string; name: string }>(
      "select id, name from suppliers where company_id = $1 and lower(name) = lower($2)",
      [actor.companyId, name],
    );
    return again.rows[0];
  }
  await recordAudit(
    actor,
    {
      action: "supplier.create",
      entityType: "supplier",
      entityId: inserted.rows[0].id,
      summary: `Новый поставщик «${name}» — ${from}`,
      details: { name, from },
    },
    client,
  );
  return inserted.rows[0];
}

/** A posted receipt: its supplier, what of it is unpaid and when it is due. Null for other documents. */
export async function receiptPaymentState(
  companyId: string,
  documentId: string,
  today: string,
): Promise<{
  supplierId: string;
  supplierName: string;
  label: string;
  amount: number;
  unpaid: number;
  dueOn: string | null;
  overdue: boolean;
} | null> {
  const pool = getPool();
  const result = await pool.query<{
    supplier_id: string;
    supplier_name: string;
    number: number;
    amount: string;
    doc_date: string;
    payment_days: number | null;
  }>(
    `select sd.supplier_id, s.name as supplier_name, sd.number, sd.amount, to_char(sd.doc_date, 'YYYY-MM-DD') as doc_date, s.payment_days
     from supplier_documents sd
     join suppliers s on s.id = sd.supplier_id and s.company_id = sd.company_id
     where sd.company_id = $1 and sd.document_id = $2 and sd.kind = 'receipt'`,
    [companyId, documentId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const state = await supplierDebt(pool, companyId, row.supplier_id, today);
  const unpaid = state?.unpaid.get(documentId) ?? 0;
  const dueOn = row.payment_days === null ? row.doc_date : addDays(row.doc_date, row.payment_days);
  return {
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    label: documentNumber("receipt", row.number),
    amount: Number(row.amount),
    unpaid,
    dueOn,
    overdue: unpaid > 0 && dueOn < today,
  };
}

/** The supplier with this name (case aside), if there is one: a draft is linked to it, a new one waits for posting. */
export async function findSupplierId(runner: Runner, companyId: string, name: string | null): Promise<string | null> {
  if (!name) return null;
  const result = await runner.query<{ id: string }>("select id from suppliers where company_id = $1 and lower(name) = lower($2)", [
    companyId,
    name,
  ]);
  return result.rows[0]?.id ?? null;
}
