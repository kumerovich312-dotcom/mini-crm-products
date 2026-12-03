import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { EmployeeCard } from "@/components/staff/employee-card";
import { todayInAppZone } from "@/lib/dates";
import { loadSalaryTab } from "@/modules/payroll/payroll.actions";
import { loadEmployeeCard } from "@/modules/staff/staff.actions";
import { loadTelegramPanel } from "@/modules/telegram/telegram.actions";
import { requireCompany } from "@/server/context";
import { has } from "@/server/permissions";

export const dynamic = "force-dynamic";

export default async function EmployeePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ id }, { tab }] = await Promise.all([params, searchParams]);
  const result = await loadEmployeeCard(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Сотрудник" back={{ href: "/dashboard/staff", label: "Сотрудники" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  // The «Зарплата» tab only for those who see payroll.
  const context = await requireCompany();
  const [salary, telegram] = await Promise.all([has(context, "payroll.view") ? loadSalaryTab(id) : null, loadTelegramPanel(id)]);
  return (
    <EmployeeCard
      key={result.data.employee.id}
      data={result.data}
      today={todayInAppZone()}
      salary={salary?.ok ? salary.data : null}
      telegram={telegram.ok ? telegram.data : null}
      initialTab={tab === "salary" ? "salary" : tab === "history" ? "history" : "card"}
    />
  );
}
