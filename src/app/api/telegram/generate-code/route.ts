import { randomInt } from "node:crypto";

import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { recordAudit } from "@/server/audit";
import { has, isRole } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

const LIMIT = 5;
const WINDOW_MS = 10 * 60_000;

function generateCode() {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `telegram-generate-code:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: rateLimitHeaders(rate, LIMIT) });
  }

  const session = await getSession();
  if (!session?.companyId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isRole(session.role) || !has({ permissions: await loadPermissions(session.companyId, session.role) }, "settings.manage")) {
    return NextResponse.json({ error: "Недостаточно прав для этого действия." }, { status: 403 });
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const code = generateCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      const result = await getPool().query<{ code: string; expires_at: string }>(
        `insert into telegram_connection_codes (company_id, code, expires_at)
         values ($1, $2, $3) returning code, expires_at`,
        [session.companyId, code, expiresAt],
      );
      await recordAudit(
        {
          companyId: session.companyId,
          userId: session.userId,
          email: session.email,
          fullName: session.fullName,
          role: session.role,
        },
        {
          action: "telegram.connect_code",
          entityType: "company",
          entityId: session.companyId,
          summary: "Создан код подключения Telegram-бота",
        },
      );
      return NextResponse.json(result.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") {
        console.error("Telegram connection code failed", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
      }
    }
  }

  return NextResponse.json({ error: "Не удалось сгенерировать код подключения." }, { status: 500 });
}
