// The customer display (the small screen next to the till) shows the shop's payment QR: one picture for
// the whole company. Server code without "use server": the actions, the settings and the till's data use it.

import type { Pool, PoolClient } from "pg";

import { mediaPublicUrl } from "@/lib/media-client";
import type { PosDisplay } from "@/modules/pos/types";

type Runner = Pool | PoolClient;

/** What every till of the company sends to its customer display. */
export async function shopDisplay(runner: Runner, companyId: string): Promise<PosDisplay> {
  const result = await runner.query<{ qr_path: string | null }>("select qr_path from pos_displays where company_id = $1", [companyId]);
  const path = result.rows[0]?.qr_path;
  return { qr: path ? mediaPublicUrl(path) : null };
}

/** For the list of settings: how many tills work and whether the payment QR is there. */
export async function posSummary(runner: Runner, companyId: string): Promise<{ registers: number; qr: boolean }> {
  const result = await runner.query<{ registers: number; qr: boolean }>(
    `select (select count(*)::int from pos_registers where company_id = $1 and archived_at is null) as registers,
            exists (select 1 from pos_displays where company_id = $1 and qr_path is not null) as qr`,
    [companyId],
  );
  return result.rows[0];
}
