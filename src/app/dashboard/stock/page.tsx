import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StockGrid } from "@/components/stock/stock-grid";
import { loadStockPage } from "@/modules/stock/stock.actions";
import type { StockAvailability } from "@/modules/stock/types";

export const dynamic = "force-dynamic";

export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; category?: string; stock?: string; page?: string }>;
}) {
  const params = await searchParams;
  const result = await loadStockPage({
    query: params.q ?? null,
    categoryId: params.category ?? null,
    availability: (params.stock as StockAvailability | undefined) ?? "all",
    page: Number(params.page) || 1,
  });
  return (
    <>
      <PageHeader
        title="Остатки"
        description="Сколько товара на каждой точке. Остаток меняется только проведённым документом: приёмкой, списанием, перемещением или инвентаризацией."
      />
      {result.ok ? (
        <StockGrid data={result.data} />
      ) : (
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      )}
    </>
  );
}
