import pg from "pg";

pg.types.setTypeParser(20, (value) => Number(value));
pg.types.setTypeParser(1700, (value) => Number(value));

type Operator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "is" | "not_is";
type Request = {
  table: string;
  operation: "select" | "insert" | "update" | "delete" | "upsert";
  columns?: string;
  values?: Record<string, unknown> | Array<Record<string, unknown>>;
  filters: Array<{ column: string; operator: Operator; value: unknown }>;
  order: Array<{ column: string; ascending: boolean }>;
  limit?: number;
  count?: "exact";
  head?: boolean;
  single?: "single" | "maybeSingle";
  returning?: boolean;
  onConflict?: string;
};

const TABLES = new Set([
  "companies", "profiles", "categories", "products", "product_media", "custom_fields", "custom_field_categories",
  "product_custom_values", "api_keys", "imports", "import_errors",
  "telegram_connection_codes", "telegram_connections", "telegram_product_drafts",
]);

let pool: pg.Pool | null = null;

function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is missing.");
    pool = new pg.Pool({
      connectionString,
      max: Number(process.env.DATABASE_POOL_SIZE || 5),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return pool;
}

function id(value: string) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(value)) throw new Error(`Invalid SQL identifier: ${value}`);
  return `"${value}"`;
}

function columns(value = "*") {
  return value.trim() === "*" ? "*" : value.split(",").map((item) => id(item.trim())).join(", ");
}

function normalize(rows: pg.QueryResultRow[], single?: Request["single"]) {
  if (single === "single") {
    if (rows.length !== 1) throw new Error(`Expected one row, received ${rows.length}.`);
    return rows[0];
  }
  if (single === "maybeSingle") {
    if (rows.length > 1) throw new Error(`Expected zero or one row, received ${rows.length}.`);
    return rows[0] ?? null;
  }
  return rows;
}

async function execute(request: Request): Promise<any> {
  if (!TABLES.has(request.table)) return { data: null, error: new Error("Table is not available."), count: null };
  const values: unknown[] = [];
  const add = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const where: string[] = [];

  for (const filter of request.filters) {
    const column = id(filter.column);
    if (filter.operator === "is" || filter.operator === "not_is") {
      where.push(`${column} IS ${filter.operator === "not_is" ? "NOT " : ""}NULL`);
    } else if (filter.operator === "in") {
      const items = Array.isArray(filter.value) ? filter.value : [];
      where.push(items.length ? `${column} IN (${items.map(add).join(", ")})` : "FALSE");
    } else {
      const operator = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[filter.operator];
      where.push(`${column} ${operator} ${add(filter.value)}`);
    }
  }

  const table = id(request.table);
  const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  try {
    if (request.operation === "select") {
      let count: number | null = null;
      if (request.count === "exact") {
        const result = await getPool().query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM ${table}${whereSql}`, values);
        count = Number(result.rows[0]?.count ?? 0);
      }
      if (request.head) return { data: null, error: null, count };
      const order = request.order.map((item) => `${id(item.column)} ${item.ascending ? "ASC" : "DESC"}`).join(", ");
      const limit = request.limit ? ` LIMIT ${Math.max(1, Math.min(10_000, request.limit))}` : "";
      const result = await getPool().query(
        `SELECT ${columns(request.columns)} FROM ${table}${whereSql}${order ? ` ORDER BY ${order}` : ""}${limit}`,
        values,
      );
      return { data: normalize(result.rows, request.single), error: null, count };
    }

    if (request.operation === "delete") {
      const returning = request.returning ? ` RETURNING ${columns(request.columns)}` : "";
      const result = await getPool().query(`DELETE FROM ${table}${whereSql}${returning}`, values);
      return { data: request.returning ? normalize(result.rows, request.single) : null, error: null, count: result.rowCount };
    }

    const rows = Array.isArray(request.values) ? request.values : [request.values ?? {}];
    if (request.operation === "update") {
      const assignments = Object.entries(rows[0]).map(([column, value]) => `${id(column)} = ${add(value)}`);
      const returning = request.returning ? ` RETURNING ${columns(request.columns)}` : "";
      const result = await getPool().query(`UPDATE ${table} SET ${assignments.join(", ")}${whereSql}${returning}`, values);
      return { data: request.returning ? normalize(result.rows, request.single) : null, error: null, count: result.rowCount };
    }

    const insertColumns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const tuples = rows.map((row) => `(${insertColumns.map((column) => add(row[column] ?? null)).join(", ")})`);
    let conflict = "";
    if (request.operation === "upsert") {
      const conflictColumns = (request.onConflict ?? "id").split(",").map((item) => item.trim());
      const conflictSet = new Set(conflictColumns);
      conflict = ` ON CONFLICT (${conflictColumns.map(id).join(", ")}) DO UPDATE SET ${insertColumns
        .filter((column) => !conflictSet.has(column))
        .map((column) => `${id(column)} = EXCLUDED.${id(column)}`)
        .join(", ")}`;
    }
    const returning = request.returning ? ` RETURNING ${columns(request.columns)}` : "";
    const result = await getPool().query(
      `INSERT INTO ${table} (${insertColumns.map(id).join(", ")}) VALUES ${tuples.join(", ")}${conflict}${returning}`,
      values,
    );
    return { data: request.returning ? normalize(result.rows, request.single) : null, error: null, count: result.rowCount };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error : new Error(String(error)), count: null };
  }
}

class Builder implements PromiseLike<any> {
  private request: Request;
  constructor(table: string) {
    this.request = { table, operation: "select", filters: [], order: [] };
  }
  select(columns = "*", options?: { count?: "exact"; head?: boolean }) {
    if (this.request.operation !== "select") this.request.returning = true;
    this.request.columns = columns; this.request.count = options?.count; this.request.head = options?.head; return this;
  }
  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) { this.request.operation = "insert"; this.request.values = values; return this; }
  update(values: Record<string, unknown>) { this.request.operation = "update"; this.request.values = values; return this; }
  delete() { this.request.operation = "delete"; return this; }
  upsert(values: Record<string, unknown> | Array<Record<string, unknown>>, options?: { onConflict?: string }) {
    this.request.operation = "upsert"; this.request.values = values; this.request.onConflict = options?.onConflict; return this;
  }
  private filter(column: string, operator: Operator, value: unknown) { this.request.filters.push({ column, operator, value }); return this; }
  eq(column: string, value: unknown) { return this.filter(column, "eq", value); }
  neq(column: string, value: unknown) { return this.filter(column, "neq", value); }
  gt(column: string, value: unknown) { return this.filter(column, "gt", value); }
  gte(column: string, value: unknown) { return this.filter(column, "gte", value); }
  lt(column: string, value: unknown) { return this.filter(column, "lt", value); }
  lte(column: string, value: unknown) { return this.filter(column, "lte", value); }
  in(column: string, value: unknown[]) { return this.filter(column, "in", value); }
  is(column: string, value: null) { return this.filter(column, "is", value); }
  not(column: string, operator: "is", value: null) { if (operator !== "is") throw new Error("Unsupported filter."); return this.filter(column, "not_is", value); }
  order(column: string, options?: { ascending?: boolean }) { this.request.order.push({ column, ascending: options?.ascending !== false }); return this; }
  limit(value: number) { this.request.limit = value; return this; }
  single() { this.request.single = "single"; this.request.returning = this.request.operation !== "select" ? true : this.request.returning; return execute(this.request); }
  maybeSingle() { this.request.single = "maybeSingle"; return execute(this.request); }
  then(onfulfilled?: (value: any) => any, onrejected?: (reason: unknown) => any) { return execute(this.request).then(onfulfilled, onrejected); }
}

/**
 * Product search of the main app (catalog_search_products, migration 0009): word forms, typos,
 * the shop's synonyms, SKU and barcode. Ids of the best matches first; products with every word
 * when there are any, otherwise those with the most words.
 */
async function searchProductIds(companyId: string, query: string, limit: number): Promise<string[]> {
  const result = await getPool().query<{ product_id: string }>(
    `select f.product_id
     from (
       select s.*, bool_or(s.exact or s.all_words) over () as complete
       from catalog_search_products($1, $2) s
     ) f
     join products p on p.id = f.product_id and p.company_id = $1
     where f.exact or f.all_words or not f.complete
     order by f.exact desc, f.all_words desc, f.matched desc, f.word_match desc, f.score desc, p.updated_at desc
     limit $3`,
    [companyId, query.slice(0, 200), limit],
  );
  return result.rows.map((row) => row.product_id);
}

const database = { from: (table: string) => new Builder(table), searchProductIds };

export function getDatabase() {
  return database;
}
