import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { DocumentsList } from "@/components/stock/documents-list";
import { loadDocumentsPage } from "@/modules/stock/documents.actions";
import type { DocumentKind, DocumentStatus } from "@/modules/stock/types";

export const dynamic = "force-dynamic";

export default async function StockDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; status?: string; point?: string; month?: string; q?: string; product?: string; page?: string }>;
}) {
  const params = await searchParams;
  const result = await loadDocumentsPage({
    kind: (params.kind as DocumentKind | "returns" | undefined) ?? null,
    status: (params.status as DocumentStatus | undefined) ?? null,
    warehouseId: params.point ?? null,
    month: params.month ?? null,
    query: params.q ?? null,
    productId: params.product ?? null,
    page: Number(params.page) || 1,
  });
  return (
    <>
      <PageHeader
        title="Документы склада"
        description="Каждое изменение остатка — документ: приёмка, оприходование, списание, перемещение, инвентаризация, возвраты."
        hint={
          <p>
            Черновик остаток не меняет. Проведённый документ не правится — его можно отменить, и склад вернётся как было
            (если товар ещё на месте).
          </p>
        }
      />
      {result.ok ? (
        <DocumentsList data={result.data} />
      ) : (
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      )}
    </>
  );
}
