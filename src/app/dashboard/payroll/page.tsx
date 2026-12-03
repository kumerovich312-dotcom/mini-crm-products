import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { PayrollMonth } from "@/components/payroll/payroll-month";
import { loadPayrollMonth } from "@/modules/payroll/payroll.actions";

export const dynamic = "force-dynamic";

export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month } = await searchParams;
  const result = await loadPayrollMonth(month);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Зарплата" />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <PayrollMonth data={result.data} />;
}
