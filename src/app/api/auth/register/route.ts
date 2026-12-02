import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";

import { createSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";

const LIMIT = 10;
const WINDOW_MS = 10 * 60_000;

export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `register:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: rateLimitHeaders(rate, LIMIT) });
  }

  const payload = (await request.json()) as { email?: unknown; password?: unknown };
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  const password = typeof payload.password === "string" ? payload.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "Некорректный email." }, { status: 400 });
  if (password.length < 8) return NextResponse.json({ error: "Пароль должен содержать минимум 8 символов." }, { status: 400 });

  const client = await getPool().connect();
  try {
    await client.query("begin");
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await client.query<{ id: string; email: string }>(
      "insert into users (email, password_hash) values ($1, $2) returning id, email",
      [email, passwordHash],
    );
    const user = result.rows[0];
    await createSession(user.id, client);
    await client.query("commit");
    return NextResponse.json({ user });
  } catch (error) {
    await client.query("rollback");
    const typed = error as { code?: string };
    if (typed.code === "23505") return NextResponse.json({ error: "Пользователь с таким email уже существует." }, { status: 409 });
    console.error("Registration failed", error);
    return NextResponse.json({ error: "Не удалось создать пользователя." }, { status: 500 });
  } finally {
    client.release();
  }
}
