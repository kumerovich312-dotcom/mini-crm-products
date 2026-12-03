import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import type { CompanyContext } from "@/server/context";

/** Who did it: the signed-in user's company context without the rights. */
export type AuditActor = Omit<CompanyContext, "permissions">;

export type AuditEntry = {
  /** "<entity>.<verb>", e.g. "product.delete", "category.update". */
  action: `${string}.${string}`;
  entityType: string;
  entityId?: string | null;
  /** One line in Russian for the log page, e.g. «Удалён товар «Кроссовки» (TT-0001-1234)». */
  summary: string;
  /** Machine-readable specifics: changed fields with old and new values, counts. Never secrets. */
  details?: Record<string, unknown>;
};

/**
 * Appends a row to the company's action log (audit_log is append-only in the database).
 * Pass the transaction client when the change runs in one, so the change and its record commit together.
 */
export async function recordAudit(context: AuditActor, entry: AuditEntry, runner: Pool | PoolClient = getPool()) {
  await runner.query(
    `insert into audit_log (company_id, actor_user_id, actor_name, action, entity_type, entity_id, summary, details)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      context.companyId,
      context.userId,
      context.fullName?.trim() || context.login,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.summary.slice(0, 500),
      JSON.stringify(entry.details ?? {}),
    ],
  );
}

/**
 * Many rows at once, e.g. one per product of a bulk action: one insert instead of thousands.
 * Same rules as recordAudit(): pass the transaction client.
 */
export async function recordAuditMany(
  context: AuditActor,
  entries: AuditEntry[],
  runner: Pool | PoolClient = getPool(),
) {
  if (entries.length === 0) return;
  await runner.query(
    `insert into audit_log (company_id, actor_user_id, actor_name, action, entity_type, entity_id, summary, details)
     select $1, $2, $3, e.action, e.entity_type, e.entity_id, e.summary, e.details
     from unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::jsonb[])
       as e(action, entity_type, entity_id, summary, details)`,
    [
      context.companyId,
      context.userId,
      context.fullName?.trim() || context.login,
      entries.map((entry) => entry.action),
      entries.map((entry) => entry.entityType),
      entries.map((entry) => entry.entityId ?? null),
      entries.map((entry) => entry.summary.slice(0, 500)),
      entries.map((entry) => JSON.stringify(entry.details ?? {})),
    ],
  );
}

type Changes = Record<string, { from: unknown; to: unknown }>;

/** Field-by-field difference between two plain records, for `details.changes`. */
export function diffFields<T extends Record<string, unknown>>(before: T, after: Partial<T>): Changes {
  const changes: Changes = {};
  for (const key of Object.keys(after)) {
    const from = before[key];
    const to = after[key];
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[key] = { from, to };
  }
  return changes;
}
