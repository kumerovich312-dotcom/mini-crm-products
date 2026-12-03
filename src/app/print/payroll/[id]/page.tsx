import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Payslip } from "@/components/payroll/payslip";
import { PrintError } from "@/components/stock/print-parts";
import { getSession } from "@/lib/auth/session";
import { loadPayslip } from "@/modules/payroll/payroll.actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Расчётный листок" };

// Outside the dashboard shell: the page prints only the payslip.
export default async function PayslipPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ month?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const [{ id }, { month }] = await Promise.all([params, searchParams]);
  const result = await loadPayslip(id, month);
  if (!result.ok) return <PrintError text={result.error} back={{ href: "/dashboard/payroll", label: "К зарплате" }} />;
  return <Payslip data={result.data} printedAt={new Date().toISOString()} />;
}
