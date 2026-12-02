import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { LabelPrintView } from "@/components/labels/label-print-view";
import { getSession } from "@/lib/auth/session";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Печать этикеток" };

// Outside the dashboard shell: the page prints only the labels. ?products=<id>,<id>,…
export default async function LabelsPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ products?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { products } = await searchParams;
  const raw = Array.isArray(products) ? products.join(",") : (products ?? "");
  // One more than allowed, so the page can say there were too many.
  const productIds = raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, MAX_LABEL_PRODUCTS + 1);

  return <LabelPrintView productIds={productIds} />;
}
