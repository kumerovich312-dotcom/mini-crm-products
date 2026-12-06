// Goods leaving a point by a sale and coming back by a return, and goods held for online orders.
// No "use server": the orders module calls these inside its transactions. Stock still changes only by
// posted documents (stock_post_document); a reservation changes only `reserved` (stock_reserve).
//
// Services ride in «Продажа» and «Возврат от покупателя» as lines (reports find sales by these
// documents) but move nothing: no balance is checked or held for them and they cost 0.

import type { PoolClient } from "pg";

import { ActionError } from "@/server/context";

export type StockLine = { variantId: string; quantity: number };

export type SaleDocument = {
  documentId: string;
  /** Cost of one piece as it left the point; null — unknown. */
  costs: Map<string, number | null>;
  /** Pieces the books did not have (a till sale that already happened); an auto «Оприходование» covered them. */
  oversold: Array<{ variantId: string; missing: number }>;
};

type Actor = { id: string | null; name: string };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function merge(lines: StockLine[]): StockLine[] {
  const byVariant = new Map<string, number>();
  for (const line of lines) byVariant.set(line.variantId, round3((byVariant.get(line.variantId) ?? 0) + line.quantity));
  return [...byVariant.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([variantId, quantity]) => ({ variantId, quantity }))
    .sort((a, b) => a.variantId.localeCompare(b.variantId));
}

async function insertDocument(
  client: PoolClient,
  companyId: string,
  doc: {
    kind: "sale" | "posting" | "customer_return";
    warehouseId: string;
    orderId: string;
    docDate: string;
    source: "pos" | "order";
    comment: string | null;
    reason?: string | null;
    actor: Actor;
    lines: Array<{ variantId: string; quantity: number; price: number | null }>;
  },
): Promise<string> {
  const created = await client.query<{ id: string }>(
    `insert into stock_documents (company_id, kind, warehouse_id, doc_date, source, order_id, comment, reason, created_by, created_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id`,
    [companyId, doc.kind, doc.warehouseId, doc.docDate, doc.source, doc.orderId, doc.comment?.slice(0, 1000) ?? null, doc.reason ?? null, doc.actor.id, doc.actor.name],
  );
  const id = created.rows[0].id;
  await client.query(
    `insert into stock_document_lines (company_id, document_id, variant_id, quantity, price, sort_order)
     select $1, $2, l.variant_id, l.quantity, l.price, l.position
     from unnest($3::uuid[], $4::numeric[], $5::numeric[]) with ordinality as l(variant_id, quantity, price, position)`,
    [companyId, id, doc.lines.map((line) => line.variantId), doc.lines.map((line) => line.quantity), doc.lines.map((line) => line.price)],
  );
  await client.query("select stock_post_document($1, $2, $3, $4)", [companyId, id, doc.actor.id, doc.actor.name]);
  return id;
}

/** Which of these variants are services. */
export async function serviceVariantIds(client: Pick<PoolClient, "query">, companyId: string, variantIds: string[]): Promise<Set<string>> {
  if (variantIds.length === 0) return new Set();
  const result = await client.query<{ id: string }>(
    `select v.id
     from product_variants v
     join products p on p.id = v.product_id and p.company_id = v.company_id
     where v.company_id = $1 and v.id = any($2::uuid[]) and p.kind = 'service'`,
    [companyId, variantIds],
  );
  return new Set(result.rows.map((row) => row.id));
}

/** "Чайник электрический (ABC-00012)", for messages about goods that are short. */
async function variantNames(client: PoolClient, companyId: string, variantIds: string[]): Promise<Map<string, string>> {
  const result = await client.query<{ id: string; name: string; sku: string }>(
    `select v.id, p.name, v.sku
     from product_variants v
     join products p on p.id = v.product_id and p.company_id = v.company_id
     where v.company_id = $1 and v.id = any($2::uuid[])`,
    [companyId, variantIds],
  );
  return new Map(result.rows.map((row) => [row.id, `${row.name} (${row.sku})`]));
}

/**
 * Takes the goods of a sale from the point: a posted «Продажа» linked to the order.
 * `coverShortage` — a till sale that already happened: pieces the books lack are first added by an
 * automatic «Оприходование» with the same order, so the stock never goes below zero and the gap is visible.
 * Otherwise a shortage is an error with the names of the goods.
 */
export async function postSaleDocument(
  client: PoolClient,
  companyId: string,
  input: {
    warehouseId: string;
    orderId: string;
    docDate: string;
    source: "pos" | "order";
    comment: string;
    lines: StockLine[];
    actor: Actor;
    coverShortage: boolean;
    pointName: string;
  },
): Promise<SaleDocument> {
  const lines = merge(input.lines);
  if (lines.length === 0) throw new ActionError("В продаже нет товаров.");
  const services = await serviceVariantIds(client, companyId, lines.map((line) => line.variantId));
  const goods = lines.filter((line) => !services.has(line.variantId));
  const ids = goods.map((line) => line.variantId);

  // The balance rows in one order, the same order stock_post_document uses.
  const balances = await client.query<{ variant_id: string; quantity: string }>(
    `select variant_id, quantity from stock_balances
     where company_id = $1 and warehouse_id = $2 and variant_id = any($3::uuid[])
     order by variant_id
     for update`,
    [companyId, input.warehouseId, ids],
  );
  const onHand = new Map(balances.rows.map((row) => [row.variant_id, Number(row.quantity)]));
  const oversold = goods
    .map((line) => ({ variantId: line.variantId, missing: round3(line.quantity - (onHand.get(line.variantId) ?? 0)) }))
    .filter((line) => line.missing > 0);

  if (oversold.length > 0 && !input.coverShortage) {
    const names = await variantNames(client, companyId, oversold.map((line) => line.variantId));
    const list = oversold
      .slice(0, 5)
      .map((line) => `${names.get(line.variantId) ?? "товар"} — не хватает ${line.missing} шт`)
      .join("; ");
    throw new ActionError(`На точке «${input.pointName}» не хватает товара: ${list}. Проверьте остаток или поменяйте точку заказа.`);
  }
  if (oversold.length > 0) {
    await insertDocument(client, companyId, {
      kind: "posting",
      warehouseId: input.warehouseId,
      orderId: input.orderId,
      docDate: input.docDate,
      source: input.source,
      comment: `Продано больше, чем было по учёту: ${input.comment}. Проверьте остаток пересчётом.`,
      actor: input.actor,
      lines: oversold.map((line) => ({ variantId: line.variantId, quantity: line.missing, price: null })),
    });
  }

  const documentId = await insertDocument(client, companyId, {
    kind: "sale",
    warehouseId: input.warehouseId,
    orderId: input.orderId,
    docDate: input.docDate,
    source: input.source,
    comment: input.comment,
    actor: input.actor,
    lines: lines.map((line) => ({ ...line, price: null })),
  });
  const moved = await client.query<{ variant_id: string; unit_cost: string | null }>(
    "select variant_id, unit_cost from stock_movements where company_id = $1 and document_id = $2 and not is_reversal",
    [companyId, documentId],
  );
  const costs = new Map<string, number | null>(moved.rows.map((row) => [row.variant_id, row.unit_cost === null ? null : Number(row.unit_cost)]));
  // Nothing was bought to sell a service.
  for (const id of services) costs.set(id, 0);
  return { documentId, costs, oversold };
}

/** Goods brought back to a point: a posted «Возврат от покупателя» at the cost they left with. */
export async function postReturnDocument(
  client: PoolClient,
  companyId: string,
  input: {
    warehouseId: string;
    orderId: string;
    docDate: string;
    source: "pos" | "order";
    reason: string;
    lines: Array<{ variantId: string; quantity: number; unitCost: number | null }>;
    actor: Actor;
  },
): Promise<string> {
  const byVariant = new Map<string, { quantity: number; cost: number; known: boolean }>();
  for (const line of input.lines) {
    const entry = byVariant.get(line.variantId) ?? { quantity: 0, cost: 0, known: true };
    entry.quantity = round3(entry.quantity + line.quantity);
    entry.cost += line.quantity * (line.unitCost ?? 0);
    entry.known = entry.known && line.unitCost !== null;
    byVariant.set(line.variantId, entry);
  }
  const lines = [...byVariant.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([variantId, entry]) => ({
      variantId,
      quantity: entry.quantity,
      price: entry.known && entry.quantity > 0 ? Math.round((entry.cost / entry.quantity) * 100) / 100 : null,
    }));
  return insertDocument(client, companyId, {
    kind: "customer_return",
    warehouseId: input.warehouseId,
    orderId: input.orderId,
    docDate: input.docDate,
    source: input.source,
    comment: null,
    reason: input.reason.slice(0, 200),
    actor: input.actor,
    lines,
  });
}

/**
 * Holds (quantity > 0) or lets go (quantity < 0) pieces at a point for an online order.
 * Holds only what is free there; returns how many pieces were actually held or let go.
 */
export async function reserveStock(client: PoolClient, companyId: string, warehouseId: string, variantId: string, quantity: number): Promise<number> {
  // A service has no balance row: stock_reserve finds nothing to hold and returns 0.
  if (quantity === 0) return 0;
  const result = await client.query<{ changed: string }>("select stock_reserve($1, $2, $3, $4) as changed", [
    companyId,
    warehouseId,
    variantId,
    quantity,
  ]);
  return Number(result.rows[0].changed);
}

/** What is free at a point (on hand minus held for orders), per variant. */
export async function freeStock(client: PoolClient, companyId: string, warehouseId: string, variantIds: string[]): Promise<Map<string, number>> {
  if (variantIds.length === 0) return new Map();
  const result = await client.query<{ variant_id: string; free: string }>(
    `select variant_id, quantity - reserved as free from stock_balances
     where company_id = $1 and warehouse_id = $2 and variant_id = any($3::uuid[])`,
    [companyId, warehouseId, variantIds],
  );
  return new Map(result.rows.map((row) => [row.variant_id, Number(row.free)]));
}
