import { FileQuestion } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { DocumentEditor } from "@/components/stock/document-editor";
import { loadStockDocument } from "@/modules/stock/documents.actions";

export const dynamic = "force-dynamic";

export default async function StockDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadStockDocument(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Документ" back={{ href: "/dashboard/stock/documents", label: "Документы" }} />
        <EmptyState icon={FileQuestion} title="Документ не открыть" description={result.error} />
      </>
    );
  }
  return <DocumentEditor data={result.data} />;
}
