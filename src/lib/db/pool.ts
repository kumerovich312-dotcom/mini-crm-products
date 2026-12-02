import { Pool, types } from "pg";

types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => Number(value));
// Timestamps and dates come back as strings, so rows survive JSON and
// server-action serialization unchanged (ISO 8601 for timestamps).
// This module can be evaluated more than once (dev reloads, separate server bundles),
// so the wrapped parser may already be ours and return a string: handle both.
for (const oid of [1184, 1114]) {
  const previous = types.getTypeParser(oid) as (value: string) => unknown;
  types.setTypeParser(oid, (value: string) => {
    const parsed = previous(value);
    return parsed instanceof Date ? parsed.toISOString() : parsed;
  });
}
types.setTypeParser(1082, (value: string) => value);

let pool: Pool | null = null;

export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is missing.");

    pool = new Pool({
      connectionString,
      max: Number(process.env.DATABASE_POOL_SIZE || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  return pool;
}
