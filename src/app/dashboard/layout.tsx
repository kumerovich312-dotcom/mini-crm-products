import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/layout/dashboard-shell";
import {
  NAV_GROUPS,
  SIDEBAR_CLOSED_GROUPS_COOKIE,
  SIDEBAR_COLLAPSED_COOKIE,
  type ShellInfo,
} from "@/components/layout/nav-config";
import { getSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import { isRole, type Permission } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

export const dynamic = "force-dynamic";

const GROUP_IDS = new Set(NAV_GROUPS.map((group) => group.id));
const numberFormat = new Intl.NumberFormat("ru-RU");

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");

  let company: { name: string; logo_path: string | null; products: number; drafts: number } | null = null;
  let permissions: Permission[] = [];
  if (session.companyId) {
    const result = await getPool().query<{ name: string; logo_path: string | null; products: number; drafts: number }>(
      `select c.name, c.logo_path,
              (select count(*)::int from products p where p.company_id = c.id) as products,
              (select count(*)::int from stock_documents d where d.company_id = c.id and d.status = 'draft') as drafts
       from companies c
       where c.id = $1`,
      [session.companyId],
    );
    company = result.rows[0] ?? null;
    if (isRole(session.role)) permissions = await loadPermissions(session.companyId, session.role);
  }

  const info: ShellInfo = {
    companyName: company?.name ?? "Компания",
    logoUrl: company?.logo_path ? mediaPublicUrl(company.logo_path) : null,
    role: isRole(session.role) ? session.role : null,
    permissions,
    userName: session.fullName?.trim() || session.email,
    counters: {
      products: numberFormat.format(company?.products ?? 0),
      drafts: company?.drafts ? numberFormat.format(company.drafts) : "",
    },
  };

  const store = await cookies();
  const collapsed = store.get(SIDEBAR_COLLAPSED_COOKIE)?.value === "1";
  // Only known group ids are kept, so a damaged cookie cannot break the page.
  const closedGroups = (store.get(SIDEBAR_CLOSED_GROUPS_COOKIE)?.value ?? "")
    .split(/,|%2C/i)
    .filter((id) => GROUP_IDS.has(id));

  return (
    <DashboardShell info={info} initialCollapsed={collapsed} initialClosedGroups={closedGroups}>
      {children}
    </DashboardShell>
  );
}
