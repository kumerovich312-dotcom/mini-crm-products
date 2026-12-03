import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { TimesheetPrint } from "@/components/payroll/payslip";
import { PrintError } from "@/components/stock/print-parts";
import { getSession } from "@/lib/auth/session";
import { getCompany } from "@/modules/catalog/queries";
import { loadTimesheet } from "@/modules/payroll/payroll.actions";
import { requireCompany } from "@/server/context";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Табель" };

// Outside the dashboard shell: the page prints only the timesheet.
export default async function TimesheetPrintPage({ searchParams }: { searchParams: Promise<{ month?: string; point?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { month, point } = await searchParams;
  const result = await loadTimesheet(month, point);
  if (!result.ok) return <PrintError text={result.error} back={{ href: "/dashboard/timesheet", label: "К табелю" }} />;
  const company = await getCompany((await requireCompany()).companyId);
  return <TimesheetPrint data={result.data} companyName={company.name} printedAt={new Date().toISOString()} />;
}
