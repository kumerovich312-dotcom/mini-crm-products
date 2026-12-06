import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import type {
  DocumentKind,
  DocumentSource,
  DocumentStatus,
  StockDocument,
  StockDocumentLine,
  StockDocumentListItem,
} from "@/modules/stock/types";
import type { VariantOptions } from "@/types/database";

// Stock documents: server-only reads. Posting and cancelling happen in the database
// (stock_post_document / stock_cancel_document, migration 0013); the actions call them.

type Runner = Pool | PoolClient;

/** Characteristic ids in the company's order, for variant titles like "38 / чёрный". */
export async function variantAxisOrder(companyId: string, runner: Runner = getPool()): Promise<string[]> {
  const result = await runner.query<{ id: string }>(
    "select id from custom_fields where company_id = $1 order by sort_order, name",
    [companyId],
  );
  return result.rows.map((row) => row.id);
}

type DocumentDbRow = {
  id: string;
  kind: DocumentKind;
  number: number;
  status: DocumentStatus;
  doc_date: string;
  warehouse_id: string;
  to_warehouse_id: string | null;
  supplier: string | null;
  supplier_id: string | null;
  supplier_doc: string | null;
  reason: string | null;
  comment: string | null;
  source: DocumentSource;
  count_started_at: string | null;
  created_by_name: string;
  created_at: string;
  posted_by_name: string | null;
  posted_at: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
};

const num = (value: string | null) => (value === null ? null : Number(value));

/** A document with its lines. Lines of a draft carry what is on hand at its point now. */
export async function readDocument(
  companyId: string,
  id: string,
  options: { runner?: Runner; lock?: boolean; withCost?: boolean } = {},
): Promise<StockDocument | null> {
  const runner = options.runner ?? getPool();
  const docResult = await runner.query<DocumentDbRow>(
    `select id, kind, number, status, to_char(doc_date, 'YYYY-MM-DD') as doc_date, warehouse_id, to_warehouse_id,
            supplier, supplier_id, supplier_doc, reason, comment, source, count_started_at, created_by_name, created_at,
            posted_by_name, posted_at, cancelled_by_name, cancelled_at
     from stock_documents
     where company_id = $1 and id = $2
     ${options.lock ? "for update" : ""}`,
    [companyId, id],
  );
  const doc = docResult.rows[0];
  if (!doc) return null;

  const [lines, axes] = await Promise.all([
    runner.query<{
      id: string;
      variant_id: string;
      product_id: string;
      product_name: string;
      options: VariantOptions;
      sku: string;
      barcode: string | null;
      expected: string | null;
      quantity: string | null;
      defect: string;
      price: string | null;
      on_hand: string | null;
      avg_cost: string | null;
      moved: string | null;
      posted_cost: string | null;
      is_service: boolean;
    }>(
      `select l.id, l.variant_id, v.product_id, p.name as product_name, v.options, v.sku, v.barcode, p.kind = 'service' as is_service,
              l.expected, l.quantity, l.defect, l.price,
              case when d.status = 'draft' then coalesce(b.quantity, 0) end as on_hand,
              b.avg_cost,
              m.moved, m.posted_cost
       from stock_document_lines l
       join stock_documents d on d.id = l.document_id and d.company_id = l.company_id
       join product_variants v on v.id = l.variant_id and v.company_id = l.company_id
       join products p on p.id = v.product_id and p.company_id = v.company_id
       left join stock_balances b on b.warehouse_id = d.warehouse_id and b.variant_id = l.variant_id
       left join lateral (
         select sum(sm.quantity) as moved,
                (array_agg(sm.unit_cost order by sm.id))[1] as posted_cost
         from stock_movements sm
         where sm.document_id = d.id and sm.variant_id = l.variant_id
           and sm.warehouse_id = d.warehouse_id and not sm.is_reversal
       ) m on d.status <> 'draft'
       where l.company_id = $1 and l.document_id = $2
       order by l.sort_order, l.created_at, p.name`,
      [companyId, id],
    ),
    variantAxisOrder(companyId, runner),
  ]);

  return {
    id: doc.id,
    kind: doc.kind,
    number: doc.number,
    status: doc.status,
    docDate: doc.doc_date,
    warehouseId: doc.warehouse_id,
    toWarehouseId: doc.to_warehouse_id,
    supplier: doc.supplier,
    supplierId: doc.supplier_id,
    supplierDoc: doc.supplier_doc,
    reason: doc.reason,
    comment: doc.comment,
    source: doc.source,
    countStartedAt: doc.count_started_at,
    createdByName: doc.created_by_name,
    createdAt: doc.created_at,
    postedByName: doc.posted_by_name,
    postedAt: doc.posted_at,
    cancelledByName: doc.cancelled_by_name,
    cancelledAt: doc.cancelled_at,
    lines: lines.rows.map(
      (row): StockDocumentLine => ({
        id: row.id,
        variantId: row.variant_id,
        productId: row.product_id,
        productName: row.product_name,
        variantTitle: variantLabel(row.options ?? {}, axes),
        sku: row.sku,
        barcode: row.barcode,
        expected: num(row.expected),
        quantity: num(row.quantity),
        defect: Number(row.defect),
        price: options.withCost ? num(row.price) : null,
        onHand: num(row.on_hand),
        avgCost: options.withCost ? num(row.avg_cost) : null,
        postedCost: options.withCost ? num(row.posted_cost) : null,
        movedQuantity: num(row.moved),
        isService: row.is_service,
      }),
    ),
  };
}

export type DocumentListFilters = {
  /** One type, "returns" for both kinds of returns, or all. */
  kind?: DocumentKind | "returns" | null;
  status?: DocumentStatus | null;
  warehouseId?: string | null;
  /** "2026-12". */
  month?: string | null;
  query?: string | null;
  /** Only documents with this product (any of its variants): «Все документы по товару» from the card. */
  productId?: string | null;
  /** «Только своя точка»: documents from or to this point only; set by the server, never from the URL. */
  ownPointId?: string | null;
};

export const DOCUMENTS_PAGE_SIZE = 50;

function listWhere(companyId: string, filters: DocumentListFilters, withKind: boolean) {
  const params: unknown[] = [companyId];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  // Sales are seen in «Продажи магазинов» and in the orders, not among the documents.
  const where = ["d.company_id = $1", "d.kind <> 'sale'"];
  if (withKind && filters.kind) {
    if (filters.kind === "returns") where.push("d.kind in ('customer_return', 'supplier_return')");
    else where.push(`d.kind = ${add(filters.kind)}`);
  }
  if (filters.status) where.push(`d.status = ${add(filters.status)}`);
  if (filters.warehouseId) {
    const ref = add(filters.warehouseId);
    where.push(`(d.warehouse_id = ${ref} or d.to_warehouse_id = ${ref})`);
  }
  if (filters.ownPointId) {
    const ref = add(filters.ownPointId);
    where.push(`(d.warehouse_id = ${ref} or d.to_warehouse_id = ${ref})`);
  }
  if (filters.productId) {
    where.push(`exists (select 1 from stock_document_lines pl
             join product_variants pv on pv.id = pl.variant_id and pv.company_id = pl.company_id
             where pl.document_id = d.id and pl.company_id = d.company_id and pv.product_id = ${add(filters.productId)})`);
  }
  if (filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
    const ref = add(`${filters.month}-01`);
    where.push(`d.doc_date >= ${ref}::date and d.doc_date < (${ref}::date + interval '1 month')`);
  }
  const query = (filters.query ?? "").trim();
  if (query) {
    const digits = /^(?:[А-ЯA-Z]{2}-?)?0*(\d{1,9})$/i.exec(query.replace(/\s+/g, ""));
    const text = add(`%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
    const parts = [
      `d.supplier ilike ${text}`,
      `d.supplier_doc ilike ${text}`,
      `d.reason ilike ${text}`,
      `d.comment ilike ${text}`,
      `exists (select 1 from stock_document_lines l
               join product_variants v on v.id = l.variant_id and v.company_id = l.company_id
               join products p on p.id = v.product_id and p.company_id = v.company_id
               where l.document_id = d.id and l.company_id = d.company_id
                 and (p.name ilike ${text} or v.sku ilike ${text} or v.barcode = ${add(query)}))`,
    ];
    if (digits) parts.push(`d.number = ${add(Number(digits[1]))}`);
    where.push(`(${parts.join(" or ")})`);
  }
  return { where: where.join(" and "), params, add };
}

/** A page of documents (newest first) and counts by type for the tabs. */
export async function listDocuments(
  companyId: string,
  filters: DocumentListFilters,
  page: number,
  withCost: boolean,
): Promise<{ items: StockDocumentListItem[]; total: number; counts: Record<string, number> }> {
  const pool = getPool();
  const list = listWhere(companyId, filters, true);
  const offset = list.add(Math.max(0, page - 1) * DOCUMENTS_PAGE_SIZE);
  const limit = list.add(DOCUMENTS_PAGE_SIZE);
  const counted = listWhere(companyId, filters, false);

  const [rows, counts] = await Promise.all([
    pool.query<{
      id: string;
      kind: DocumentKind;
      number: number;
      status: DocumentStatus;
      doc_date: string;
      created_at: string;
      warehouse_name: string;
      to_warehouse_name: string | null;
      supplier: string | null;
      supplier_doc: string | null;
      reason: string | null;
      comment: string | null;
      source: DocumentSource;
      created_by_name: string;
      lines: number;
      quantity: string | null;
      amount: string | null;
      total: number;
    }>(
      `select d.id, d.kind, d.number, d.status, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date, d.created_at,
              w.name as warehouse_name, tw.name as to_warehouse_name,
              d.supplier, d.supplier_doc, d.reason, d.comment, d.source, d.created_by_name,
              l.lines, l.quantity,
              case
                when d.status = 'draft' then l.draft_amount
                when d.kind = 'count' then mv.signed_amount
                else abs(mv.signed_amount)
              end as amount,
              count(*) over ()::int as total
       from stock_documents d
       join warehouses w on w.id = d.warehouse_id and w.company_id = d.company_id
       left join warehouses tw on tw.id = d.to_warehouse_id and tw.company_id = d.company_id
       left join lateral (
         select count(*)::int as lines,
                case when d.kind = 'count'
                  then sum(dl.quantity - coalesce(dl.expected, 0)) filter (where dl.quantity is not null)
                  else sum(coalesce(dl.quantity, 0))
                end as quantity,
                case when d.kind in ('receipt', 'posting')
                  then sum((coalesce(dl.quantity, 0) - dl.defect) * dl.price)
                end as draft_amount
         from stock_document_lines dl
         where dl.document_id = d.id and dl.company_id = d.company_id
       ) l on true
       left join lateral (
         select sum(sm.quantity * sm.unit_cost) as signed_amount
         from stock_movements sm
         where sm.document_id = d.id and sm.company_id = d.company_id
           and sm.warehouse_id = d.warehouse_id and not sm.is_reversal
       ) mv on d.status <> 'draft'
       where ${list.where}
       order by d.doc_date desc, d.created_at desc
       offset ${offset} limit ${limit}`,
      list.params,
    ),
    pool.query<{ kind: DocumentKind; count: number }>(
      `select d.kind, count(*)::int as count from stock_documents d where ${counted.where} group by d.kind`,
      counted.params,
    ),
  ]);

  return {
    total: rows.rows[0]?.total ?? 0,
    counts: Object.fromEntries(counts.rows.map((row) => [row.kind, row.count])),
    items: rows.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      number: row.number,
      status: row.status,
      docDate: row.doc_date,
      createdAt: row.created_at,
      warehouseName: row.warehouse_name,
      toWarehouseName: row.to_warehouse_name,
      supplier: row.supplier,
      supplierDoc: row.supplier_doc,
      reason: row.reason,
      comment: row.comment,
      source: row.source,
      quantity: Number(row.quantity ?? 0),
      amount: withCost && row.amount !== null ? Number(row.amount) : null,
      authorName: row.created_by_name,
      lines: row.lines,
    })),
  };
}

/** Drafts a user created and nobody has posted yet: the «Уволить» dialog warns about them. */
export async function countDraftsBy(companyId: string, userId: string, runner: Runner = getPool()): Promise<number> {
  const result = await runner.query<{ count: number }>(
    "select count(*)::int as count from stock_documents where company_id = $1 and created_by = $2 and status = 'draft'",
    [companyId, userId],
  );
  return result.rows[0].count;
}
