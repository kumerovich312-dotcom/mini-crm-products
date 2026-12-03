import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { createId } from "@/lib/create-id";
import { getPool } from "@/lib/db/pool";
import { createOwnerCard } from "@/modules/staff/queries";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";

const LIMIT = 20;
const WINDOW_MS = 10 * 60_000;

function makeSlug(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${normalized || "company"}-${createId().slice(0, 8)}`;
}

export async function POST(request: Request) {
  const rate = checkRateLimit({ key: `onboard-company:${getRequestIp(request)}`, limit: LIMIT, windowMs: WINDOW_MS });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: rateLimitHeaders(rate, LIMIT) });
  }

  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const payload = (await request.json()) as { full_name?: unknown; company_name?: unknown; sku_prefix?: unknown };
  const companyName = typeof payload.company_name === "string" ? payload.company_name.trim() : "";
  const skuPrefix = typeof payload.sku_prefix === "string" ? payload.sku_prefix.trim().toUpperCase() : "";
  const fullName = typeof payload.full_name === "string" && payload.full_name.trim() ? payload.full_name.trim() : null;
  if (!companyName) return NextResponse.json({ error: "company_name is required." }, { status: 400 });
  if (!/^[A-Z0-9]{2,6}$/.test(skuPrefix)) return NextResponse.json({ error: "Invalid sku_prefix." }, { status: 400 });

  const client = await getPool().connect();
  try {
    await client.query("begin");
    const existing = await client.query(
      `select p.*, row_to_json(c.*) as company
       from profiles p join companies c on c.id = p.company_id
       where p.user_id = $1 limit 1`,
      [session.userId],
    );
    if (existing.rows[0]) {
      await client.query("commit");
      const { company, ...profile } = existing.rows[0];
      return NextResponse.json({ profile, company, existing: true });
    }

    const companyResult = await client.query(
      `insert into companies (name, slug, sku_prefix, currency)
       values ($1, $2, $3, 'KGS') returning *`,
      [companyName, makeSlug(companyName), skuPrefix],
    );
    const company = companyResult.rows[0];
    const profileResult = await client.query(
      `insert into profiles (user_id, company_id, email, full_name, role)
       values ($1, $2, $3, $4, 'owner') returning *`,
      [session.userId, company.id, session.email, fullName],
    );
    await createOwnerCard(client, { companyId: company.id, userId: session.userId, fullName, login: session.login });
    await client.query("commit");
    return NextResponse.json({ profile: profileResult.rows[0], company, existing: false });
  } catch (error) {
    await client.query("rollback");
    console.error("Company onboarding failed", error);
    return NextResponse.json({ error: "Не удалось создать компанию." }, { status: 500 });
  } finally {
    client.release();
  }
}
