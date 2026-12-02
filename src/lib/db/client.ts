"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import type { DataTable, FilterOperator, QueryRequest, QueryResponse } from "@/lib/db/query";

class QueryBuilder implements PromiseLike<QueryResponse<any>> {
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
    this.request.operation = "insert";
    this.request.values = values;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.request.operation = "update";
    this.request.values = values;
    return this;
  }

  delete() {
    this.request.operation = "delete";
    return this;
  }

  upsert(values: Record<string, unknown> | Array<Record<string, unknown>>, options?: { onConflict?: string }) {
    this.request.operation = "upsert";
    this.request.values = values;
    this.request.onConflict = options?.onConflict;
    return this;
  }

  private filter(column: string, operator: FilterOperator, value: unknown) {
    this.request.filters?.push({ column, operator, value });
    return this;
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
    if (operator !== "is") throw new Error("Only not(..., 'is', null) is supported.");
    return this.filter(column, "not_is", value);
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.request.order?.push({ column, ascending: options?.ascending !== false });
    return this;
  }

  limit(value: number) {
    this.request.limit = value;
    return this;
  }

  single() {
    this.request.single = "single";
    this.request.returning = this.request.operation !== "select" ? true : this.request.returning;
    return this.execute();
  }

  maybeSingle() {
    this.request.single = "maybeSingle";
    return this.execute();
  }

  private async execute(): Promise<QueryResponse<any>> {
    try {
      const response = await fetch("/api/db", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(this.request),
      });
      const payload = (await response.json()) as QueryResponse<any>;
      if (!response.ok && !payload.error) {
        return { data: null, error: { message: `Database request failed with status ${response.status}.` }, count: null };
      }
      return payload;
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : String(error) }, count: null };
    }
  }

  then<TResult1 = QueryResponse<any>, TResult2 = never>(
    onfulfilled?: ((value: QueryResponse<any>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

type AuthUser = { id: string; email: string };

async function authRequest(path: string, body?: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json()) as { user?: AuthUser; error?: string };
  return {
    response,
    user: payload.user ?? null,
    error: response.ok ? null : new Error(payload.error ?? "Authentication failed."),
  };
}

export const db = {
  from(table: DataTable) {
    return new QueryBuilder(table);
  },
  auth: {
    async signUp(credentials: { email: string; password: string }) {
      const result = await authRequest("/api/auth/register", credentials);
      return {
        data: { user: result.user, session: result.user ? { access_token: "cookie-session" } : null },
        error: result.error,
      };
    },
    async signInWithPassword(credentials: { email: string; password: string }) {
      const result = await authRequest("/api/auth/login", credentials);
      return { data: { user: result.user }, error: result.error };
    },
    async getUser() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store" });
        const payload = (await response.json()) as { user?: AuthUser };
        return { data: { user: payload.user ?? null }, error: null };
      } catch (error) {
        return { data: { user: null }, error: error as Error };
      }
    },
    async getSession() {
      const result = await this.getUser();
      return {
        data: { session: result.data.user ? { access_token: "cookie-session", user: result.data.user } : null },
        error: result.error,
      };
    },
    async signOut() {
      const result = await authRequest("/api/auth/logout");
      return { error: result.error };
    },
  },
  storage: {
    from(_bucket: string) {
      void _bucket;
      return {
        async upload(path: string, file: Blob, options?: { contentType?: string; upsert?: boolean }) {
          const form = new FormData();
          form.set("path", path);
          form.set("file", file);
          if (options?.contentType) form.set("contentType", options.contentType);
          form.set("upsert", String(options?.upsert === true));
          const response = await fetch("/api/media/upload", { method: "POST", body: form });
          const payload = (await response.json()) as { path?: string; error?: string };
          return {
            data: response.ok ? { path: payload.path ?? path } : null,
            error: response.ok ? null : new Error(payload.error ?? "File upload failed."),
          };
        },
        getPublicUrl(path: string) {
          return { data: { publicUrl: `/media/${path.split("/").map(encodeURIComponent).join("/")}` } };
        },
      };
    },
  },
};
