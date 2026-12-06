// The customer display of a point (the small screen next to the till): the payment QR, the payee's name
// and a line for the idle screen. Server code without "use server": the actions and the till's data use it.

import type { Pool, PoolClient } from "pg";

import { mediaPublicUrl } from "@/lib/media-client";
import type { PosDisplay } from "@/modules/pos/types";

type Runner = Pool | PoolClient;

export const PAYEE_MAX = 80;
export const NOTE_MAX = 120;

export type PointDisplayRow = {
  warehouseId: string;
  pointName: string;
  qrUrl: string | null;
  payee: string | null;
  note: string | null;
};

/** Every working point with what its customer display shows (nothing set — all null). */
export async function listPointDisplays(runner: Runner, companyId: string): Promise<PointDisplayRow[]> {
  const result = await runner.query<{ id: string; name: string; qr_path: string | null; payee: string | null; note: string | null }>(
    `select w.id, w.name, d.qr_path, d.payee, d.note
     from warehouses w
     left join pos_displays d on d.company_id = w.company_id and d.warehouse_id = w.id
     where w.company_id = $1 and w.archived_at is null
     order by w.sort_order, w.name`,
    [companyId],
  );
  return result.rows.map((row) => ({
    warehouseId: row.id,
    pointName: row.name,
    qrUrl: row.qr_path ? mediaPublicUrl(row.qr_path) : null,
    payee: row.payee,
    note: row.note,
  }));
}

/** What the till of this point sends to its customer display. */
export async function pointDisplay(runner: Runner, companyId: string, warehouseId: string): Promise<PosDisplay> {
  const result = await runner.query<{ qr_path: string | null; payee: string | null; note: string | null }>(
    "select qr_path, payee, note from pos_displays where company_id = $1 and warehouse_id = $2",
    [companyId, warehouseId],
  );
  const row = result.rows[0];
  return { qr: row?.qr_path ? mediaPublicUrl(row.qr_path) : null, payee: row?.payee ?? null, note: row?.note ?? null };
}
