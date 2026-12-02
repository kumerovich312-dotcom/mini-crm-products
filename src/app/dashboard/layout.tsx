import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/layout/dashboard-shell";
import { getSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");

  let companyName: string | null = null;
  if (session.companyId) {
    const result = await getPool().query<{ name: string }>("select name from companies where id = $1", [session.companyId]);
    companyName = result.rows[0]?.name ?? null;
  }

  return <DashboardShell companyName={companyName}>{children}</DashboardShell>;
}
