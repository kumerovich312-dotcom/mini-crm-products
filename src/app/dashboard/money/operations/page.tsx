import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { OperationsPage } from "@/components/money/operations-page";
import { PageHeader } from "@/components/page-header";
import { loadOperationsPage } from "@/modules/money/money.actions";

export const dynamic = "force-dynamic";

type SearchParams = { kind?: string; month?: string; pay?: string; category?: string; q?: string; page?: string };

export default async function MoneyOperationsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const result = await loadOperationsPage({
    kind: params.kind,
    month: params.month,
    pay: params.pay,
    categoryId: params.category,
    query: params.q,
    page: params.page,
  });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Операции" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <OperationsPage data={result.data} />;
}
