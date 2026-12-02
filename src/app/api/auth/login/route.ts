import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";

import { createSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";

const LIMIT = 10;
const WINDOW_MS = 10 * 60_000;

export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `login:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: rateLimitHeaders(rate, LIMIT) });
  }

  const payload = (await request.json()) as { email?: unknown; password?: unknown };
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  const password = typeof payload.password === "string" ? payload.password : "";
  const result = await getPool().query<{ id: string; email: string; password_hash: string }>(
    "select id, email, password_hash from users where email = $1 limit 1",
    [email],
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return NextResponse.json({ error: "Неверный email или пароль." }, { status: 401 });
  }

  await createSession(user.id);
  return NextResponse.json({ user: { id: user.id, email: user.email } });
}
