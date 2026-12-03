import { NextResponse } from "next/server";

import { logAppError } from "@/lib/errors";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { ActionError } from "@/server/context";
import { acceptInvite } from "@/modules/staff/invites";

const LIMIT = 10;
const WINDOW_MS = 10 * 60_000;

/** The employee sets the password on a one-time link and is signed in. */
export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `accept-invite:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Слишком много попыток. Подождите 10 минут." },
      { status: 429, headers: rateLimitHeaders(rate, LIMIT) },
    );
  }

  const payload = (await request.json().catch(() => ({}))) as { token?: unknown; password?: unknown };
  const token = typeof payload.token === "string" ? payload.token : "";
  const password = typeof payload.password === "string" ? payload.password : "";
  try {
    await acceptInvite(token, password);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    logAppError("Accept invite error", error);
    return NextResponse.json({ error: "Не удалось задать пароль. Попробуйте ещё раз." }, { status: 500 });
  }
}
