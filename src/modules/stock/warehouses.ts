import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";

// Warehouses and points of a company: shops, warehouses, pickup points. Server-only reads.

import type { Warehouse, WarehouseKind, WarehouseRow } from "@/modules/stock/types";

export { WAREHOUSE_KINDS, WAREHOUSE_KIND_LABELS } from "@/modules/stock/types";
export type { Warehouse, WarehouseKind, WarehouseRow } from "@/modules/stock/types";

type WarehouseDbRow = {
  id: string;
  name: string;
  kind: WarehouseKind;
  address: string | null;
  phone: string | null;
  sells_here: boolean;
  bot_mentions: boolean;
  is_main: boolean;
  sort_order: number;
  archived_at: Date | null;
};

const WAREHOUSE_COLUMNS = `w.id, w.name, w.kind, w.address, w.phone, w.sells_here, w.bot_mentions, w.is_main, w.sort_order, w.archived_at`;

function toWarehouse(row: WarehouseDbRow): Warehouse {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    address: row.address,
    phone: row.phone,
    sellsHere: row.sells_here,
    botMentions: row.bot_mentions,
    isMain: row.is_main,
    sortOrder: row.sort_order,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
  };
}

/** Points in the company's order (the order of the columns in «Остатки»); archived ones last. */
export async function listWarehouses(
  companyId: string,
  options: { includeArchived?: boolean } = {},
  runner: Pool | PoolClient = getPool(),
): Promise<Warehouse[]> {
  const result = await runner.query<WarehouseDbRow>(
    `select ${WAREHOUSE_COLUMNS}
     from warehouses w
     where w.company_id = $1 ${options.includeArchived ? "" : "and w.archived_at is null"}
     order by w.archived_at is not null, w.sort_order, w.name`,
    [companyId],
  );
  return result.rows.map(toWarehouse);
}

/** Points with what lies there, for «Склады и точки». */
export async function listWarehouseRows(companyId: string): Promise<WarehouseRow[]> {
  const result = await getPool().query<
    WarehouseDbRow & { quantity: string; value: string | null; unknown_cost: string; has_documents: boolean; drafts: number }
  >(
    `select ${WAREHOUSE_COLUMNS},
            coalesce(b.quantity, 0) as quantity,
            b.value,
            coalesce(b.unknown_cost, 0) as unknown_cost,
            exists (
              select 1 from stock_documents d
              where d.company_id = w.company_id and (d.warehouse_id = w.id or d.to_warehouse_id = w.id)
            ) as has_documents,
            (select count(*)::int from stock_documents d
             where d.company_id = w.company_id and d.status = 'draft'
               and (d.warehouse_id = w.id or d.to_warehouse_id = w.id)) as drafts
     from warehouses w
     left join lateral (
       select sum(sb.quantity) as quantity,
              sum(sb.quantity * sb.avg_cost) as value,
              sum(sb.quantity) filter (where sb.avg_cost is null) as unknown_cost
       from stock_balances sb
       where sb.company_id = w.company_id and sb.warehouse_id = w.id
     ) b on true
     where w.company_id = $1
     order by w.archived_at is not null, w.sort_order, w.name`,
    [companyId],
  );
  return result.rows.map((row) => ({
    ...toWarehouse(row),
    quantity: Number(row.quantity),
    value: row.value === null ? null : Number(row.value),
    unknownCost: Number(row.unknown_cost),
    hasDocuments: row.has_documents,
    drafts: row.drafts,
  }));
}

/** One point of the company, locked for a change when a client is given. */
export async function getWarehouse(companyId: string, id: string, runner: Pool | PoolClient = getPool(), lock = false) {
  const result = await runner.query<WarehouseDbRow>(
    `select ${WAREHOUSE_COLUMNS} from warehouses w where w.company_id = $1 and w.id = $2 ${lock ? "for update" : ""}`,
    [companyId, id],
  );
  return result.rows[0] ? toWarehouse(result.rows[0]) : null;
}
