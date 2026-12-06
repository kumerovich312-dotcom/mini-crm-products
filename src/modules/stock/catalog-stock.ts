import type { PoolClient } from "pg";

import { todayInAppZone } from "@/lib/dates";
import { formatQuantity } from "@/modules/catalog/variant-helpers";
import { serviceVariantIds } from "@/modules/stock/sales";
import { documentNumber } from "@/modules/stock/types";
import { recordAudit } from "@/server/audit";
import { ActionError, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

// What the catalog asks of the warehouse: initial stock of new goods and whether goods have a past
// on the warehouse (then they cannot be deleted, only hidden or switched off).

export type InitialStockLine = { variantId: string; quantity: number };

const actorName = (context: CompanyContext) => context.fullName?.trim() || context.login;

/**
 * Stock typed when a product or a variant is created: a posted «Оприходование» on the main point
 * (cost unknown). Returns its number ("ОП-0012"), or null when there is nothing to post.
 */
export async function postInitialStock(
  client: PoolClient,
  context: CompanyContext,
  lines: InitialStockLine[],
  comment: string,
): Promise<string | null> {
  const typed = lines.filter((line) => line.quantity > 0);
  if (typed.length === 0) return null;
  // A service has no stock: nothing of it is posted, whatever was typed.
  const services = await serviceVariantIds(client, context.companyId, typed.map((line) => line.variantId));
  const positive = typed.filter((line) => !services.has(line.variantId));
  if (positive.length === 0) return null;
  if (!has(context, "stock.post")) {
    throw new ActionError(
      "Начальный остаток вносит сотрудник с правом проводить складские документы. Сохраните товар с остатком 0 — остаток оприходуют документом.",
      403,
    );
  }
  const main = await client.query<{ id: string }>("select stock_main_warehouse($1) as id", [context.companyId]);
  const warehouseId = main.rows[0].id;
  const point = await client.query<{ name: string }>("select name from warehouses where company_id = $1 and id = $2", [
    context.companyId,
    warehouseId,
  ]);
  const created = await client.query<{ id: string; number: number }>(
    `insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by, created_by_name, doc_date)
     values ($1, 'posting', $2, 'card', $3, $4, $5, $6)
     returning id, number`,
    [context.companyId, warehouseId, comment, context.userId, actorName(context), todayInAppZone()],
  );
  const doc = created.rows[0];
  await client.query(
    `insert into stock_document_lines (company_id, document_id, variant_id, quantity, sort_order)
     select $1, $2, l.variant_id, l.quantity, l.position
     from unnest($3::uuid[], $4::numeric[]) with ordinality as l(variant_id, quantity, position)`,
    [context.companyId, doc.id, positive.map((line) => line.variantId), positive.map((line) => line.quantity)],
  );
  await client.query("select stock_post_document($1, $2, $3, $4)", [context.companyId, doc.id, context.userId, actorName(context)]);

  const number = documentNumber("posting", doc.number);
  const total = positive.reduce((sum, line) => sum + line.quantity, 0);
  await recordAudit(
    context,
    {
      action: "stock_document.post",
      entityType: "stock_document",
      entityId: doc.id,
      summary: `Проведён документ Оприходование ${number} · ${point.rows[0]?.name ?? "основная точка"} · ${formatQuantity(
        Math.round(total * 1000) / 1000,
      )} шт (${comment.toLowerCase()})`.slice(0, 500),
      details: { kind: "posting", number: doc.number, source: "card", lines: positive.length, quantity: total },
    },
    client,
  );
  return number;
}

export type ImportedStock = { productId: string; total: number; row: number };

/**
 * «Остаток» from an import file is the product's total over all points. The difference goes to the
 * main point by one posted «Инвентаризация» (one per batch of rows), so the history shows who loaded
 * which file. Products with variants are left out (their stock is per variant).
 */
export async function applyImportedStock(
  client: PoolClient,
  context: CompanyContext,
  targets: ImportedStock[],
  fileName: string,
): Promise<{ number: string | null; problems: Array<{ row: number; total: number; message: string }> }> {
  if (targets.length === 0) return { number: null, problems: [] };
  if (!has(context, "stock.adjust")) {
    return {
      number: null,
      problems: [
        {
          row: targets[0].row,
          total: targets[0].total,
          message: "Остатки из файла не загружены: менять остаток может сотрудник с правом «Поправить остаток». Остальные колонки сохранены.",
        },
      ],
    };
  }
  const main = await client.query<{ id: string }>("select stock_main_warehouse($1) as id", [context.companyId]);
  const warehouseId = main.rows[0].id;
  const current = await client.query<{ product_id: string; variant_id: string; total: string; main: string; variants: number; is_service: boolean }>(
    `select v.product_id, v.id as variant_id, v.stock as total, coalesce(b.quantity, 0) as main,
            (select count(*)::int from product_variants x where x.product_id = v.product_id and x.company_id = v.company_id) as variants,
            p.kind = 'service' as is_service
     from product_variants v
     join products p on p.id = v.product_id and p.company_id = v.company_id
     left join stock_balances b on b.warehouse_id = $3 and b.variant_id = v.id and b.company_id = v.company_id
     where v.company_id = $1 and v.product_id = any($2::uuid[])
     order by v.product_id
     for update of v`,
    [context.companyId, targets.map((target) => target.productId), warehouseId],
  );
  const byProduct = new Map(current.rows.map((row) => [row.product_id, row]));
  const problems: Array<{ row: number; total: number; message: string }> = [];
  const lines: Array<{ variantId: string; expected: number; quantity: number }> = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const row = byProduct.get(target.productId);
    if (!row || seen.has(row.variant_id)) continue;
    // A service never gets a line here; 0 in the file asks for nothing, so it is not worth a note.
    if (row.is_service) {
      if (target.total !== 0) {
        problems.push({ row: target.row, total: target.total, message: "Услуга: остаток не меняется — у услуг его нет. Остальные колонки сохранены." });
      }
      continue;
    }
    if (row.variants > 1) {
      problems.push({ row: target.row, total: target.total, message: "У товара есть варианты: остаток меняется у каждого варианта документом склада." });
      continue;
    }
    seen.add(row.variant_id);
    const total = Number(row.total);
    const onMain = Number(row.main);
    const delta = Math.round((target.total - total) * 1000) / 1000;
    if (delta === 0) continue;
    const next = Math.round((onMain + delta) * 1000) / 1000;
    if (next < 0) {
      problems.push({
        row: target.row,
        total: target.total,
        message: `Остаток не изменён: на других точках уже ${formatQuantity(
          Math.round((total - onMain) * 1000) / 1000,
        )} шт — больше, чем общий остаток из файла. Поправьте остатки по точкам документом склада.`,
      });
      continue;
    }
    lines.push({ variantId: row.variant_id, expected: onMain, quantity: next });
  }
  if (lines.length === 0) return { number: null, problems };

  const comment = `Остатки из файла «${fileName}»`.slice(0, 1000);
  const created = await client.query<{ id: string; number: number }>(
    `insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by, created_by_name, count_started_at, doc_date)
     values ($1, 'count', $2, 'import', $3, $4, $5, now(), $6)
     returning id, number`,
    [context.companyId, warehouseId, comment, context.userId, actorName(context), todayInAppZone()],
  );
  const doc = created.rows[0];
  await client.query(
    `insert into stock_document_lines (company_id, document_id, variant_id, expected, quantity, sort_order)
     select $1, $2, l.variant_id, l.expected, l.quantity, l.position
     from unnest($3::uuid[], $4::numeric[], $5::numeric[]) with ordinality as l(variant_id, expected, quantity, position)`,
    [
      context.companyId,
      doc.id,
      lines.map((line) => line.variantId),
      lines.map((line) => line.expected),
      lines.map((line) => line.quantity),
    ],
  );
  await client.query("select stock_post_document($1, $2, $3, $4)", [context.companyId, doc.id, context.userId, actorName(context)]);

  const number = documentNumber("count", doc.number);
  const change = lines.reduce((sum, line) => sum + line.quantity - line.expected, 0);
  await recordAudit(
    context,
    {
      action: "stock_document.post",
      entityType: "stock_document",
      entityId: doc.id,
      summary: `Проведён документ Инвентаризация ${number} · ${comment.toLowerCase()} · позиций ${lines.length}, ${
        change > 0 ? "+" : ""
      }${formatQuantity(Math.round(change * 1000) / 1000)} шт`.slice(0, 500),
      details: { kind: "count", number: doc.number, source: "import", file: fileName, lines: lines.length, quantity: change },
    },
    client,
  );
  return { number, problems };
}

/** Variants that were in warehouse documents or orders: they keep their history and cannot be deleted. */
export async function variantsWithStockHistory(
  client: Pick<PoolClient, "query">,
  companyId: string,
  variantIds: string[],
): Promise<Map<string, { quantity: number }>> {
  if (variantIds.length === 0) return new Map();
  const result = await client.query<{ variant_id: string; quantity: string }>(
    `select v.id as variant_id, coalesce((select sum(b.quantity) from stock_balances b where b.variant_id = v.id), 0) as quantity
     from product_variants v
     where v.company_id = $1 and v.id = any($2::uuid[])
       and (exists (select 1 from stock_movements m where m.variant_id = v.id)
            or exists (select 1 from stock_document_lines l where l.variant_id = v.id)
            or exists (select 1 from order_items i where i.variant_id = v.id))`,
    [companyId, variantIds],
  );
  return new Map(result.rows.map((row) => [row.variant_id, { quantity: Number(row.quantity) }]));
}

/** Names of products (of these) that were in warehouse documents: they can be hidden, not deleted. */
export async function productsWithStockHistory(
  client: Pick<PoolClient, "query">,
  companyId: string,
  productIds: string[],
): Promise<string[]> {
  if (productIds.length === 0) return [];
  const result = await client.query<{ name: string }>(
    `select p.name
     from products p
     where p.company_id = $1 and p.id = any($2::uuid[])
       and exists (
         select 1 from product_variants v
         where v.product_id = p.id and v.company_id = p.company_id
           and (exists (select 1 from stock_movements m where m.variant_id = v.id)
                or exists (select 1 from stock_document_lines l where l.variant_id = v.id)
                or exists (select 1 from order_items i where i.variant_id = v.id))
       )
     order by p.name`,
    [companyId, productIds],
  );
  return result.rows.map((row) => row.name);
}

/** "«Кроссовки», «Футболка» и ещё 3". */
export function namesList(names: string[], max = 3): string {
  const shown = names.slice(0, max).map((name) => `«${name}»`).join(", ");
  return names.length > max ? `${shown} и ещё ${names.length - max}` : shown;
}
