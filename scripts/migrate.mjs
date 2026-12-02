// Applies numbered SQL migrations from postgres/migrations in order.
//
// - Each file is named NNNN_short_name.sql and runs once, inside its own transaction.
// - Applied versions are recorded in schema_migrations together with a checksum;
//   editing a migration after it was applied is an error (write a new one instead).
// - An advisory lock keeps two deploys from migrating at the same time.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  try {
    loadEnvFile(resolve(process.cwd(), ".env.local"));
  } catch {
    // DATABASE_URL validation below provides the actionable error.
  }
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is missing.");

const MIGRATIONS_DIR = resolve(process.cwd(), "postgres/migrations");
const FILE_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;
const LOCK_ID = 7_310_001;

async function loadMigrations() {
  const names = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
  const migrations = [];
  for (const name of names) {
    const match = FILE_RE.exec(name);
    if (!match) throw new Error(`Bad migration file name: ${name} (expected NNNN_short_name.sql).`);
    // Line endings differ between Windows checkouts and the server: hash them the same way.
    const sql = (await readFile(resolve(MIGRATIONS_DIR, name), "utf8")).replace(/\r\n/g, "\n");
    migrations.push({ version: match[1], name, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  const versions = new Set();
  for (const { version, name } of migrations) {
    if (versions.has(version)) throw new Error(`Two migrations share version ${version} (${name}).`);
    versions.add(version);
  }
  return migrations;
}

const migrations = await loadMigrations();
const client = new pg.Client({ connectionString });

try {
  await client.connect();
  await client.query("select pg_advisory_lock($1)", [LOCK_ID]);
  await client.query(`
    create table if not exists schema_migrations (
      version text primary key,
      name text not null,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);

  const applied = new Map(
    (await client.query("select version, name, checksum from schema_migrations")).rows.map((row) => [row.version, row]),
  );

  for (const known of applied.values()) {
    if (!migrations.some((migration) => migration.version === known.version)) {
      throw new Error(`Migration ${known.name} is recorded in the database but its file is missing.`);
    }
  }

  let count = 0;
  for (const migration of migrations) {
    const done = applied.get(migration.version);
    if (done) {
      if (done.checksum !== migration.checksum) {
        throw new Error(`Migration ${migration.name} was changed after it was applied. Add a new migration instead.`);
      }
      continue;
    }

    await client.query("begin");
    try {
      await client.query(migration.sql);
      await client.query("insert into schema_migrations (version, name, checksum) values ($1, $2, $3)", [
        migration.version,
        migration.name,
        migration.checksum,
      ]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw new Error(`Migration ${migration.name} failed: ${error.message}`, { cause: error });
    }
    console.log(`Applied ${migration.name}`);
    count += 1;
  }

  console.log(count === 0 ? "Database is up to date." : `Applied ${count} migration(s).`);
} finally {
  await client.end();
}
