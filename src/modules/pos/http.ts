// Shared bits of the /api/pos/* routes: answers, errors and checking a person's phone and password.
// No "use server".

import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";

import { getPool } from "@/lib/db/pool";
import { logAppError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { ActionError } from "@/server/context";
import { databaseRuleMessage } from "@/server/db-rules";
import { isRole, type Role } from "@/server/permissions";

// Compared when nobody has this login, so a wrong login takes as long as a wrong password.
const DUMMY_HASH = "$2b$12$d6ENf/.OcvM1n0vj61xmKOy2yT2tgOeRDj5ZhKhPSEnZeXC0LGzgu";

export const noStore = { "Cache-Control": "no-store" };

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { ...noStore, ...headers } });
}

export function fail(message: string, status = 400) {
  return json({ error: message }, status);
}

/** A message the till can show: ActionError and known database rules; the rest is logged. */
export function errorMessage(label: string, error: unknown): { message: string; status: number } {
  if (error instanceof ActionError) return { message: error.message, status: error.status ?? 400 };
  const rule = databaseRuleMessage(error);
  if (rule) return { message: rule, status: 400 };
  logAppError(label, error);
  return { message: "Не удалось выполнить действие. Попробуйте ещё раз.", status: 500 };
}

export function limited(request: Request, scope: string, limit = 10, windowMs = 10 * 60_000) {
  const rate = checkRateLimit({ key: `${scope}:${getRequestIp(request)}`, limit, windowMs });
  if (rate.allowed) return null;
  return json({ error: "Слишком много попыток. Подождите 10 минут." }, 429, rateLimitHeaders(rate, limit));
}

export async function readBody<T>(request: Request): Promise<Partial<T>> {
  const body = (await request.json().catch(() => null)) as unknown;
  return body && typeof body === "object" ? (body as Partial<T>) : {};
}

export type VerifiedPerson = { userId: string; companyId: string; role: Role; name: string; login: string; fullName: string | null };

/**
 * A person by phone (or email) and password. `companyId` — only a person of this company (the till's).
 * Returns null for a wrong login or password, "disabled" for a closed access.
 */
export async function verifyPerson(rawLogin: unknown, rawPassword: unknown, companyId: string | null): Promise<VerifiedPerson | null | "disabled"> {
  const text = typeof rawLogin === "string" ? rawLogin : "";
  const password = typeof rawPassword === "string" ? rawPassword.slice(0, 200) : "";
  const byEmail = text.includes("@");
  const login = byEmail ? text.trim().toLowerCase() : normalizePhone(text);
  const result = login
    ? await getPool().query<{
        id: string;
        password_hash: string;
        company_id: string | null;
        role: string | null;
        disabled_at: string | null;
        name: string | null;
        login: string;
        full_name: string | null;
      }>(
        `select u.id, u.password_hash, p.company_id, p.role, p.disabled_at, coalesce(u.phone, u.email) as login,
                coalesce(nullif(btrim(e.full_name), ''), nullif(btrim(p.full_name), '')) as name,
                p.full_name
         from users u
         left join profiles p on p.user_id = u.id ${companyId ? "and p.company_id = $2" : ""}
         left join employees e on e.user_id = u.id and e.company_id = p.company_id
         where ${byEmail ? "u.email" : "u.phone"} = $1
         limit 1`,
        companyId ? [login, companyId] : [login],
      )
    : null;
  const user = result?.rows[0];
  const matches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !matches || !user.company_id || !isRole(user.role)) return null;
  if (user.disabled_at) return "disabled";
  return {
    userId: user.id,
    companyId: user.company_id,
    role: user.role,
    name: user.name ?? user.login,
    login: user.login,
    fullName: user.name,
  };
}
