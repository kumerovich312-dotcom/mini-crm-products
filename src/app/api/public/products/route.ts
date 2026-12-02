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
    if (!companyId) return NextResponse.json({ products: [] });

    const products = await findPublicProducts(companyId, {
      query: normalize(searchParams.get("query")),
      sku: normalize(searchParams.get("sku")),
      barcode: normalize(searchParams.get("barcode")),
      category: normalize(searchParams.get("category")),
      categoryId: searchParams.get("category_id")?.trim() ?? "",
      limit: parseLimit(searchParams.get("limit")),
    });

    return NextResponse.json({ products });
  } catch (error) {
    logAppError("Public products API error", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
