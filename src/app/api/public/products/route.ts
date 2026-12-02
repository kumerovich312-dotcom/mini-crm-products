import { NextResponse } from "next/server";

import { logAppError } from "@/lib/errors";
import { getPublicCompanyId } from "@/lib/public-company";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { findPublicProducts } from "@/modules/catalog/public-products";

const PUBLIC_PRODUCTS_RATE_LIMIT = 120;
const PUBLIC_PRODUCTS_RATE_LIMIT_WINDOW_MS = 60_000;

function parseLimit(value: string | null) {
  const limit = Number(value ?? 20);

  if (!Number.isFinite(limit) || limit <= 0) {
    return 20;
  }

  return Math.min(Math.floor(limit), 50);
}

function normalize(value: string | null) {
  return (value ?? "").trim().toLowerCase();
}

function parsePrice(value: string | null) {
  if (value === null || value.trim() === "") return null;
  const price = Number(value.replace(",", "."));
  return Number.isFinite(price) && price >= 0 ? price : null;
}

/** field.size=42&field.size=43&field.color=черный → { size: ["42", "43"], color: ["черный"] }. */
function parseFieldFilters(searchParams: URLSearchParams) {
  const fields: Record<string, string[]> = {};
  for (const [name, value] of searchParams) {
    if (!name.startsWith("field.")) continue;
    const key = name.slice("field.".length).trim();
    const text = value.trim().slice(0, 200);
    if (!key || !text || key.length > 100) continue;
    if (!fields[key] && Object.keys(fields).length >= 10) continue;
    fields[key] = [...(fields[key] ?? []), text].slice(0, 20);
  }
  return fields;
}

export async function GET(request: Request) {
  const rateLimit = checkRateLimit({
    key: `public-products:${getRequestIp(request)}`,
    limit: PUBLIC_PRODUCTS_RATE_LIMIT,
    windowMs: PUBLIC_PRODUCTS_RATE_LIMIT_WINDOW_MS,
  });

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: rateLimitHeaders(rateLimit, PUBLIC_PRODUCTS_RATE_LIMIT) },
    );
  }

  const { searchParams } = new URL(request.url);

  try {
    const companyId = await getPublicCompanyId();
    if (!companyId) return NextResponse.json({ products: [], partial: false });

    const { products, partial } = await findPublicProducts(companyId, {
      query: normalize(searchParams.get("query")).slice(0, 200),
      sku: normalize(searchParams.get("sku")),
      barcode: normalize(searchParams.get("barcode")),
      category: normalize(searchParams.get("category")),
      categoryId: searchParams.get("category_id")?.trim() ?? "",
      priceMin: parsePrice(searchParams.get("price_min")),
      priceMax: parsePrice(searchParams.get("price_max")),
      fields: parseFieldFilters(searchParams),
      limit: parseLimit(searchParams.get("limit")),
    });

    return NextResponse.json({ products, partial });
  } catch (error) {
    logAppError("Public products API error", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
