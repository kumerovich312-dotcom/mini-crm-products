import { createHash, randomBytes } from "node:crypto";

import { cookies } from "next/headers";
import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";

export const SESSION_COOKIE = "mini_crm_session";
const SESSION_DAYS = 30;

export type AppSession = {
  userId: string;
  email: string;
  companyId: string | null;
  fullName: string | null;
  role: string | null;
};

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string, client?: PoolClient) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const runner = client ?? getPool();
  await runner.query("insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)", [
    userId,
    tokenHash(token),
    expiresAt,
  ]);

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function getSession(): Promise<AppSession | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const result = await getPool().query<AppSession>(
    `select
       u.id as "userId",
       u.email,
       p.company_id as "companyId",
       p.full_name as "fullName",
       p.role
     from sessions s
     join users u on u.id = s.user_id
     left join profiles p on p.user_id = u.id
     where s.token_hash = $1 and s.expires_at > now()
     limit 1`,
    [tokenHash(token)],
  );
  return result.rows[0] ?? null;
}

export async function deleteSession() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await getPool().query("delete from sessions where token_hash = $1", [tokenHash(token)]);
  store.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", expires: new Date(0) });
}
