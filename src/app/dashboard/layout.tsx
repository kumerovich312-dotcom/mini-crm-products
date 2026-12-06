import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/layout/dashboard-shell";
import {
  NAV_GROUPS,
  SIDEBAR_CLOSED_GROUPS_COOKIE,
  SIDEBAR_COLLAPSED_COOKIE,
  SIDEBAR_NARROW_COOKIE,
  type ShellInfo,
} from "@/components/layout/nav-config";
import { getSession } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import { totalSupplierDebt } from "@/modules/money/suppliers";
import { isRole, type Permission } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";
import { getOwnPoint } from "@/modules/staff/queries";

export const dynamic = "force-dynamic";

const GROUP_IDS = new Set(NAV_GROUPS.map((group) => group.id));
const numberFormat = new Intl.NumberFormat("ru-RU");

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");

  let company: { name: string; logo_path: string | null; products: number; drafts: number; staff: number; orders: number; customers: number } | null = null;
  let permissions: Permission[] = [];
  let supplierDebt = 0;
  if (session.companyId) {
    // «Только своя точка»: the drafts counter shows the drafts of that point, as the documents list does.
    const own = await getOwnPoint(session.companyId, session.userId);
    const onlyPoint = own?.only ? own.warehouseId : null;
    const result = await getPool().query<{ name: string; logo_path: string | null; products: number; drafts: number; staff: number; orders: number; customers: number }>(
      `select c.name, c.logo_path,
              (select count(*)::int from products p where p.company_id = c.id) as products,
              (select count(*)::int from stock_documents d
               where d.company_id = c.id and d.status = 'draft'
                 and ($2::uuid is null or d.warehouse_id = $2 or d.to_warehouse_id = $2)) as drafts,
              (select count(*)::int from employees e where e.company_id = c.id and e.fired_on is null) as staff,
              (select count(*)::int from orders o where o.company_id = c.id and o.status = 'new') as orders,
              (select count(*)::int from customers cu where cu.company_id = c.id and not cu.is_retail) as customers
       from companies c
       where c.id = $1`,
      [session.companyId, onlyPoint],
    );
    company = result.rows[0] ?? null;
    if (isRole(session.role)) permissions = await loadPermissions(session.companyId, session.role);
    // What the company owes suppliers, for those who see suppliers.
    if (permissions.includes("suppliers.view")) supplierDebt = await totalSupplierDebt(session.companyId);
  }

  const info: ShellInfo = {
    companyName: company?.name ?? "Компания",
    logoUrl: company?.logo_path ? mediaPublicUrl(company.logo_path) : null,
    role: isRole(session.role) ? session.role : null,
    permissions,
    userName: session.fullName?.trim() || session.login,
    counters: {
      products: numberFormat.format(company?.products ?? 0),
      drafts: company?.drafts ? numberFormat.format(company.drafts) : "",
      staff: company?.staff ? numberFormat.format(company.staff) : "",
      suppliers: supplierDebt > 0 ? numberFormat.format(Math.round(supplierDebt)) : "",
      orders: company?.orders ? numberFormat.format(company.orders) : "",
      customers: company?.customers ? numberFormat.format(company.customers) : "",
    },
  };

  const store = await cookies();
  const collapsed = store.get(SIDEBAR_COLLAPSED_COOKIE)?.value === "1";
  const narrow = store.get(SIDEBAR_NARROW_COOKIE)?.value === "1";
  // Only known group ids are kept, so a damaged cookie cannot break the page.
  const closedGroups = (store.get(SIDEBAR_CLOSED_GROUPS_COOKIE)?.value ?? "")
    .split(/,|%2C/i)
    .filter((id) => GROUP_IDS.has(id));

  return (
    <DashboardShell info={info} initialCollapsed={collapsed} initialNarrow={narrow} initialClosedGroups={closedGroups}>
      {children}
    </DashboardShell>
  );
}
