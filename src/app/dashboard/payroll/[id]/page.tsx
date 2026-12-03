import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { EmployeePayroll } from "@/components/payroll/employee-payroll";
import { loadEmployeePayroll } from "@/modules/payroll/payroll.actions";

export const dynamic = "force-dynamic";

export default async function EmployeePayrollPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const [{ id }, { month }] = await Promise.all([params, searchParams]);
  const result = await loadEmployeePayroll(id, month);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Расчёт зарплаты" back={{ href: "/dashboard/payroll", label: "Зарплата" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <EmployeePayroll key={`${result.data.employee.id}-${result.data.month}`} data={result.data} />;
}
