import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { EmployeeCard } from "@/components/staff/employee-card";
import { todayInAppZone } from "@/lib/dates";
import { loadEmployeeCard } from "@/modules/staff/staff.actions";

export const dynamic = "force-dynamic";

export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadEmployeeCard(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Сотрудник" back={{ href: "/dashboard/staff", label: "Сотрудники" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <EmployeeCard key={result.data.employee.id} data={result.data} today={todayInAppZone()} />;
}
