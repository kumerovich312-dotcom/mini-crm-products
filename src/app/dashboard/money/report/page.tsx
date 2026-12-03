import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ReportPage } from "@/components/money/report-page";
import { PageHeader } from "@/components/page-header";
import { loadReport } from "@/modules/money/money.actions";

export const dynamic = "force-dynamic";

export default async function MoneyReportPage({ searchParams }: { searchParams: Promise<{ month?: string; tab?: string }> }) {
  const { month, tab } = await searchParams;
  const result = await loadReport(month);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Итоги месяца" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <ReportPage data={result.data} tab={tab === "money" ? "money" : "profit"} />;
}
