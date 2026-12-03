import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { TimesheetPage } from "@/components/payroll/timesheet-page";
import { loadTimesheet } from "@/modules/payroll/payroll.actions";

export const dynamic = "force-dynamic";

export default async function TimesheetRoute({ searchParams }: { searchParams: Promise<{ month?: string; point?: string }> }) {
  const { month, point } = await searchParams;
  const result = await loadTimesheet(month, point);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Табель" />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <TimesheetPage data={result.data} />;
}
