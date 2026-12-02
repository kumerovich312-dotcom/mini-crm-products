import { NextResponse } from "next/server";

import { logAppError } from "@/lib/errors";
import { getPublicCompanyId } from "@/lib/public-company";
import { checkRateLimit, getRequestIp, rateLimitHeaders } from "@/lib/rate-limit";
import { serverDb } from "@/lib/db/server-client";
import type { Category, CustomField, Product, ProductCustomValue, ProductMedia } from "@/types/database";

const PUBLIC_PRODUCTS_RATE_LIMIT = 120;
const PUBLIC_PRODUCTS_RATE_LIMIT_WINDOW_MS = 60_000;

function getMediaType(media: ProductMedia) {
  return media.media_type;
}

function getMediaUrl(media: ProductMedia) {
  return media.processed_url ?? media.original_url;
}

function getCustomFieldValue(field: CustomField, value: ProductCustomValue) {
  if (field.field_type === "number") {
    return value.value_number;
  }

  if (field.field_type === "boolean") {
    return value.value_boolean;
  }

  return value.value_text;
}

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
  const companyId = await getPublicCompanyId();
  if (!companyId) return NextResponse.json({ error: "Product not found" }, { status: 404 });

  const [productResult, categoriesResult, mediaResult, customFieldsResult, customValuesResult] = await Promise.all([
    serverDb
      .from("products")
      .select("*")
      .eq("company_id", companyId)
      .eq("id", id)
      .eq("status", "active")
      .eq("is_visible_in_api", true)
      .gt("stock", 0)
      .maybeSingle(),
    serverDb.from("categories").select("*").eq("company_id", companyId),
    serverDb
      .from("product_media")
      .select("*")
      .eq("company_id", companyId)
      .eq("product_id", id)
      .order("sort_order", { ascending: true }),
    serverDb.from("custom_fields").select("*").eq("company_id", companyId).eq("is_visible_in_api", true),
    serverDb.from("product_custom_values").select("*").eq("company_id", companyId).eq("product_id", id),
  ]);

  const error =
    productResult.error ??
    categoriesResult.error ??
    mediaResult.error ??
    customFieldsResult.error ??
    customValuesResult.error;

  if (error) {
    logAppError("Public product API error", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }

  if (!productResult.data) {
    return NextResponse.json({ error: "Product not found" }, { status: 404 });
  }

  const product = productResult.data as Product;

  const categories = ((categoriesResult.data ?? []) as Category[]) ?? [];
  const category = product.category_id ? categories.find((item) => item.id === product.category_id) ?? null : null;
  const media = (((mediaResult.data ?? []) as ProductMedia[]) ?? []).map((item) => ({
    type: getMediaType(item),
    url: getMediaUrl(item),
    thumbnail_url: item.thumbnail_url,
  }));
  const customFields = ((customFieldsResult.data ?? []) as CustomField[]) ?? [];
  const customFieldById = new Map(customFields.map((field) => [field.id, field]));
  const customValues = (((customValuesResult.data ?? []) as ProductCustomValue[]) ?? []).reduce<
    Record<string, string | number | boolean | null>
  >((acc, value) => {
    const field = customFieldById.get(value.custom_field_id);

    if (field) {
      acc[field.key] = getCustomFieldValue(field, value);
    }

    return acc;
  }, {});

  return NextResponse.json({
    product: {
      id: product.id,
      sku: product.sku,
      name: product.name,
        category: category
          ? {
              id: category.id,
              name: category.name,
              code: category.code,
            }
          : null,
      price: product.price,
      stock: product.stock,
      status: product.status,
      description: product.description,
      keywords: product.keywords,
      custom_fields: customValues,
      media,
    },
  });
}
