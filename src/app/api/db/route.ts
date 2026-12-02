import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { executeDataQuery, type QueryRequest } from "@/lib/db/query";

const BLOCKED_PAYLOAD_COLUMNS = new Set(["id", "company_id", "user_id", "created_at", "updated_at"]);

function sanitizeValues(query: QueryRequest) {
  if (!query.values) return;
  const rows = Array.isArray(query.values) ? query.values : [query.values];
  for (const row of rows) {
    for (const column of BLOCKED_PAYLOAD_COLUMNS) delete row[column];
  }
}

async function ownsReference(table: string, id: unknown, companyId: string) {
  if (id === null || id === undefined || id === "") return true;
  const result = await getPool().query(`select 1 from "${table}" where id = $1 and company_id = $2 limit 1`, [id, companyId]);
  return result.rowCount === 1;
}

async function validateReferences(query: QueryRequest, companyId: string) {
  if (!query.values || !["insert", "update", "upsert"].includes(query.operation)) return true;
  const rows = Array.isArray(query.values) ? query.values : [query.values];
  for (const row of rows) {
    if (query.table === "products" && !(await ownsReference("categories", row.category_id, companyId))) return false;
    if (query.table === "product_media" && !(await ownsReference("products", row.product_id, companyId))) return false;
    if (query.table === "product_custom_values") {
      if (!(await ownsReference("products", row.product_id, companyId))) return false;
      if (!(await ownsReference("custom_fields", row.custom_field_id, companyId))) return false;
    }
    if (query.table === "import_errors" && !(await ownsReference("imports", row.import_id, companyId))) return false;
  }
  return true;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.companyId) return NextResponse.json({ data: null, error: { message: "Unauthorized" }, count: null }, { status: 401 });

  const query = (await request.json()) as QueryRequest;
  const readOnlyTables = new Set(["profiles", "telegram_connections"]);
  if (readOnlyTables.has(query.table) && query.operation !== "select") {
    return NextResponse.json({ data: null, error: { message: "Operation is not allowed." }, count: null }, { status: 403 });
  }
  if (query.table === "companies" && !["select", "update"].includes(query.operation)) {
    return NextResponse.json({ data: null, error: { message: "Operation is not allowed." }, count: null }, { status: 403 });
  }
  if (["telegram_connection_codes", "telegram_product_drafts"].includes(query.table)) {
    return NextResponse.json({ data: null, error: { message: "Table is not available to the web client." }, count: null }, { status: 403 });
  }
  if (!(await validateReferences(query, session.companyId))) {
    return NextResponse.json({ data: null, error: { message: "Referenced record is outside the current company." }, count: null }, { status: 403 });
  }
  sanitizeValues(query);
  const result = await executeDataQuery(query, { companyId: session.companyId });
  return NextResponse.json(result, { status: result.error ? 400 : 200 });
}
