import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { CountSheet } from "@/components/stock/count-sheet";
import { PrintError } from "@/components/stock/print-parts";
import { getSession } from "@/lib/auth/session";
import { loadDocumentPrint } from "@/modules/stock/documents.actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Лист для подсчёта" };

// Outside the dashboard shell: the page prints only the sheet.
export default async function CountSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  const result = await loadDocumentPrint(id);
  if (!result.ok) return <PrintError text={result.error} />;
  if (result.data.document.kind !== "count") {
    return (
      <PrintError
        text="Лист для подсчёта есть только у инвентаризации."
        back={{ href: `/dashboard/stock/documents/${result.data.document.id}`, label: "К документу" }}
      />
    );
  }
  return <CountSheet data={result.data} printedAt={new Date().toISOString()} />;
}
