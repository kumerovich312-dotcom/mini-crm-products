import { getPool } from "@/lib/db/pool";

export type AuditLogEntry = {
  id: number;
  actor_name: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  details: Record<string, unknown>;
  created_at: string;
};

export const AUDIT_PAGE_SIZE = 50;

/** Newest first. `beforeId` continues a previous page (ids only grow, so they work as a cursor). */
export async function listAuditEntries(companyId: string, beforeId: number | null) {
  const result = await getPool().query<AuditLogEntry>(
    `select id, actor_name, action, entity_type, entity_id, summary, details, created_at
     from audit_log
     where company_id = $1 and ($2::bigint is null or id < $2::bigint)
     order by id desc
     limit $3`,
    [companyId, beforeId, AUDIT_PAGE_SIZE + 1],
  );
  const hasMore = result.rows.length > AUDIT_PAGE_SIZE;
  return { entries: result.rows.slice(0, AUDIT_PAGE_SIZE), hasMore };
}
