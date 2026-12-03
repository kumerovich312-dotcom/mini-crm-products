import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PrintError } from "@/components/stock/print-parts";
import { ReceiptAct } from "@/components/stock/receipt-act";
import { getSession } from "@/lib/auth/session";
import { loadDocumentPrint } from "@/modules/stock/documents.actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Акт о расхождении при приёмке" };

// Outside the dashboard shell: the page prints only the act.
export default async function ReceiptActPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  const result = await loadDocumentPrint(id);
  if (!result.ok) return <PrintError text={result.error} />;
  if (result.data.document.kind !== "receipt") {
    return (
      <PrintError
        text="Акт о расхождении делается только к приёмке."
        back={{ href: `/dashboard/stock/documents/${result.data.document.id}`, label: "К документу" }}
      />
    );
  }
  return <ReceiptAct data={result.data} printedAt={new Date().toISOString()} />;
}
