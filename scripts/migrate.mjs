import { readFile } from "node:fs/promises";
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

const sql = await readFile(resolve(process.cwd(), "postgres/schema.sql"), "utf8");
const client = new pg.Client({ connectionString });

try {
  await client.connect();
  await client.query(sql);
  console.log("PostgreSQL schema is up to date.");
} finally {
  await client.end();
}
