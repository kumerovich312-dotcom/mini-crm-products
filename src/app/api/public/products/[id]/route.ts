import { NextResponse } from "next/server";

import { logAppError } from "@/lib/errors";
import { getPublicCompanyId } from "@/lib/public-company";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { getPublicProduct } from "@/modules/catalog/public-products";

const PUBLIC_PRODUCTS_RATE_LIMIT = 120;
const PUBLIC_PRODUCTS_RATE_LIMIT_WINDOW_MS = 60_000;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rateLimit = checkRateLimit({
    key: `public-product:${getRequestIp(request)}`,
    limit: PUBLIC_PRODUCTS_RATE_LIMIT,
    windowMs: PUBLIC_PRODUCTS_RATE_LIMIT_WINDOW_MS,
  });

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: rateLimitHeaders(rateLimit, PUBLIC_PRODUCTS_RATE_LIMIT) },
    );
  }

  const { id } = await context.params;

  try {
    const companyId = await getPublicCompanyId();
    const product = companyId ? await getPublicProduct(companyId, id) : null;
    if (!product) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    return NextResponse.json({ product });
  } catch (error) {
    logAppError("Public product API error", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
