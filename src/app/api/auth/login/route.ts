import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";

import { createSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { normalizePhone } from "@/lib/phone";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";

const LIMIT = 10;
const WINDOW_MS = 10 * 60_000;
// Compared when nobody has this login, so a wrong login takes as long as a wrong password.
const DUMMY_HASH = "$2b$12$d6ENf/.OcvM1n0vj61xmKOy2yT2tgOeRDj5ZhKhPSEnZeXC0LGzgu";

/** Login with an email or a phone number (employees log in with the phone). */
export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `login:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Слишком много попыток входа. Подождите 10 минут." },
      { status: 429, headers: rateLimitHeaders(rate, LIMIT) },
    );
  }

  const payload = (await request.json().catch(() => ({}))) as { login?: unknown; email?: unknown; password?: unknown };
  const rawLogin = typeof payload.login === "string" ? payload.login : typeof payload.email === "string" ? payload.email : "";
  const password = typeof payload.password === "string" ? payload.password : "";
  const byEmail = rawLogin.includes("@");
  const login = byEmail ? rawLogin.trim().toLowerCase() : normalizePhone(rawLogin);

  const result = login
    ? await getPool().query<{ id: string; email: string | null; password_hash: string; disabled_at: string | null }>(
        `select u.id, u.email, u.password_hash, p.disabled_at
         from users u
         left join profiles p on p.user_id = u.id
         where ${byEmail ? "u.email" : "u.phone"} = $1
         limit 1`,
        [login],
      )
    : null;
  const user = result?.rows[0];
  const matches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !matches) {
    return NextResponse.json({ error: "Неверный телефон, email или пароль." }, { status: 401 });
  }
  if (user.disabled_at) {
    return NextResponse.json({ error: "Доступ в систему закрыт. Обратитесь к руководителю." }, { status: 403 });
  }

  await createSession(user.id);
  return NextResponse.json({ user: { id: user.id, email: user.email } });
}
