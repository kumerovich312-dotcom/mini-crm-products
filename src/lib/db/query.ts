import type { PoolClient, QueryResultRow } from "pg";

import { getPool } from "@/lib/db/pool";

export const DATA_TABLES = [
  "companies",
  "profiles",
  "categories",
  "products",
  "product_media",
  "custom_fields",
  "product_custom_values",
  "api_keys",
  "imports",
  "import_errors",
  "telegram_connection_codes",
  "telegram_connections",
  "telegram_product_drafts",
] as const;

export type DataTable = (typeof DATA_TABLES)[number];
export type FilterOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "is" | "not_is";

export type QueryRequest = {
  table: DataTable;
  operation: "select" | "insert" | "update" | "delete" | "upsert";
  columns?: string;
  values?: Record<string, unknown> | Array<Record<string, unknown>>;
  filters?: Array<{ column: string; operator: FilterOperator; value: unknown }>;
  order?: Array<{ column: string; ascending: boolean }>;
  limit?: number;
  count?: "exact";
  head?: boolean;
  single?: "single" | "maybeSingle";
  onConflict?: string;
  returning?: boolean;
};

export type QueryResponse<T = unknown> = {
  data: T | null;
  error: { message: string; code?: string } | null;
  count: number | null;
};

const tableSet = new Set<string>(DATA_TABLES);

function identifier(value: string) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(value)) throw new Error(`Invalid SQL identifier: ${value}`);
  return `"${value}"`;
}

function selectedColumns(value = "*") {
  if (value.trim() === "*") return "*";
  return value
    .split(",")
    .map((column) => identifier(column.trim()))
    .join(", ");
}

function addValue(values: unknown[], value: unknown) {
  values.push(value);
  return `$${values.length}`;
}

function addFilters(
  fragments: string[],
  values: unknown[],
  filters: QueryRequest["filters"] = [],
  companyId?: string,
  table?: DataTable,
) {
  const scopedFilters = [...filters];

  if (companyId && table) {
    if (table === "companies") scopedFilters.push({ column: "id", operator: "eq", value: companyId });
    else scopedFilters.push({ column: "company_id", operator: "eq", value: companyId });
  }

  for (const filter of scopedFilters) {
    const column = identifier(filter.column);
    if (filter.operator === "is" || filter.operator === "not_is") {
      if (filter.value !== null) throw new Error("The is filter currently supports only null.");
      fragments.push(`${column} IS ${filter.operator === "not_is" ? "NOT " : ""}NULL`);
      continue;
    }

    if (filter.operator === "in") {
      if (!Array.isArray(filter.value)) throw new Error("The in filter requires an array.");
      if (filter.value.length === 0) {
        fragments.push("FALSE");
        continue;
      }
      const placeholders = filter.value.map((item) => addValue(values, item));
      fragments.push(`${column} IN (${placeholders.join(", ")})`);
      continue;
    }

    const operators = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
    fragments.push(`${column} ${operators[filter.operator]} ${addValue(values, filter.value)}`);
  }
}

function normalizeRows(rows: QueryResultRow[], single?: QueryRequest["single"]) {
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

export async function executeDataQuery<T = unknown>(
  request: QueryRequest,
  options: { companyId?: string; client?: PoolClient } = {},
): Promise<QueryResponse<T>> {
  if (!tableSet.has(request.table)) throw new Error("Table is not available.");

  const runner = options.client ?? getPool();
  const table = identifier(request.table);
  const params: unknown[] = [];
  const where: string[] = [];
  if (request.operation !== "insert" && request.operation !== "upsert") {
    addFilters(where, params, request.filters, options.companyId, request.table);
  }
  const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";

  try {
    if (request.operation === "select") {
      let count: number | null = null;
      if (request.count === "exact") {
        const countResult = await runner.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM ${table}${whereSql}`, params);
        count = Number(countResult.rows[0]?.count ?? 0);
      }
      if (request.head) return { data: null, error: null, count };

      const orderSql = (request.order ?? [])
        .map((entry) => `${identifier(entry.column)} ${entry.ascending ? "ASC" : "DESC"}`)
        .join(", ");
      const limitSql = request.limit ? ` LIMIT ${Math.max(1, Math.min(10_000, request.limit))}` : "";
      const sql = `SELECT ${selectedColumns(request.columns)} FROM ${table}${whereSql}${orderSql ? ` ORDER BY ${orderSql}` : ""}${limitSql}`;
      const result = await runner.query(sql, params);
      return { data: normalizeRows(result.rows, request.single) as T, error: null, count };
    }

    if (request.operation === "delete") {
      const returning = request.returning ? ` RETURNING ${selectedColumns(request.columns)}` : "";
      const result = await runner.query(`DELETE FROM ${table}${whereSql}${returning}`, params);
      return {
        data: request.returning ? (normalizeRows(result.rows, request.single) as T) : null,
        error: null,
        count: result.rowCount,
      };
    }

    const inputRows = Array.isArray(request.values) ? request.values : [request.values ?? {}];
    if (inputRows.length === 0) return { data: [] as T, error: null, count: 0 };

    if (options.companyId && request.table !== "companies") {
      for (const row of inputRows) row.company_id = options.companyId;
    }

    if (request.operation === "update") {
      const row = inputRows[0];
      const assignments = Object.entries(row).map(([column, value]) => `${identifier(column)} = ${addValue(params, value)}`);
      if (!assignments.length) throw new Error("Update payload is empty.");
      const returning = request.returning ? ` RETURNING ${selectedColumns(request.columns)}` : "";
      const result = await runner.query(`UPDATE ${table} SET ${assignments.join(", ")}${whereSql}${returning}`, params);
      return {
        data: request.returning ? (normalizeRows(result.rows, request.single) as T) : null,
        error: null,
        count: result.rowCount,
      };
    }

    const columns = [...new Set(inputRows.flatMap((row) => Object.keys(row)))];
    if (!columns.length) throw new Error("Insert payload is empty.");
    const tuples = inputRows.map((row) => `(${columns.map((column) => addValue(params, row[column] ?? null)).join(", ")})`);
    const returning = request.returning ? ` RETURNING ${selectedColumns(request.columns)}` : "";
    let conflict = "";

    if (request.operation === "upsert") {
      const conflictColumns = (request.onConflict ?? "id").split(",").map((column) => column.trim());
      const conflictSet = new Set(conflictColumns);
      const updates = columns.filter((column) => !conflictSet.has(column));
      conflict = ` ON CONFLICT (${conflictColumns.map(identifier).join(", ")}) DO UPDATE SET ${updates
        .map((column) => `${identifier(column)} = EXCLUDED.${identifier(column)}`)
        .join(", ")}`;
    }

    const result = await runner.query(
      `INSERT INTO ${table} (${columns.map(identifier).join(", ")}) VALUES ${tuples.join(", ")}${conflict}${returning}`,
      params,
    );
    return {
      data: request.returning ? (normalizeRows(result.rows, request.single) as T) : null,
      error: null,
      count: result.rowCount,
    };
  } catch (error) {
    const typed = error as Error & { code?: string };
    return { data: null, error: { message: typed.message, code: typed.code }, count: null };
  }
}
