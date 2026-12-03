import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { CashPage } from "@/components/money/cash-page";
import { PageHeader } from "@/components/page-header";
import { loadCashPage } from "@/modules/money/money.actions";

export const dynamic = "force-dynamic";

export default async function MoneyPage() {
  const result = await loadCashPage();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Касса" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <CashPage data={result.data} />;
}
