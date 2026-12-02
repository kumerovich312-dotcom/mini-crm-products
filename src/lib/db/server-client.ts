/* eslint-disable @typescript-eslint/no-explicit-any */
import { executeDataQuery, type DataTable, type FilterOperator, type QueryRequest } from "@/lib/db/query";

class ServerQueryBuilder implements PromiseLike<any> {
  private request: QueryRequest;

  constructor(table: DataTable) {
    this.request = { table, operation: "select", filters: [], order: [] };
  }

  select(columns = "*", options?: { count?: "exact"; head?: boolean }) {
    if (this.request.operation !== "select") this.request.returning = true;
    this.request.columns = columns;
    this.request.count = options?.count;
    this.request.head = options?.head;
    return this;
  }
  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.request.operation = "insert"; this.request.values = values; return this;
  }
  update(values: Record<string, unknown>) {
    this.request.operation = "update"; this.request.values = values; return this;
  }
  delete() { this.request.operation = "delete"; return this; }
  upsert(values: Record<string, unknown> | Array<Record<string, unknown>>, options?: { onConflict?: string }) {
    this.request.operation = "upsert"; this.request.values = values; this.request.onConflict = options?.onConflict; return this;
  }
  private filter(column: string, operator: FilterOperator, value: unknown) {
    this.request.filters?.push({ column, operator, value }); return this;
  }
  eq(column: string, value: unknown) { return this.filter(column, "eq", value); }
  neq(column: string, value: unknown) { return this.filter(column, "neq", value); }
  gt(column: string, value: unknown) { return this.filter(column, "gt", value); }
  gte(column: string, value: unknown) { return this.filter(column, "gte", value); }
  lt(column: string, value: unknown) { return this.filter(column, "lt", value); }
  lte(column: string, value: unknown) { return this.filter(column, "lte", value); }
  in(column: string, value: unknown[]) { return this.filter(column, "in", value); }
  is(column: string, value: null) { return this.filter(column, "is", value); }
  not(column: string, operator: "is", value: null) {
    if (operator !== "is") throw new Error("Unsupported filter."); return this.filter(column, "not_is", value);
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.request.order?.push({ column, ascending: options?.ascending !== false }); return this;
  }
  limit(value: number) { this.request.limit = value; return this; }
  single() { this.request.single = "single"; this.request.returning = this.request.operation !== "select" ? true : this.request.returning; return this.execute(); }
  maybeSingle() { this.request.single = "maybeSingle"; return this.execute(); }
  private execute() { return executeDataQuery(this.request); }
  then(onfulfilled?: (value: any) => any, onrejected?: (reason: unknown) => any) {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export const serverDb = {
  from(table: DataTable) {
    return new ServerQueryBuilder(table);
  },
};
