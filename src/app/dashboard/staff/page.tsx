import Link from "next/link";
import { Plus, ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StaffList } from "@/components/staff/staff-list";
import { Button } from "@/components/ui/button";
import { todayInAppZone } from "@/lib/dates";
import { loadStaffPage } from "@/modules/staff/staff.actions";

export const dynamic = "force-dynamic";

export default async function StaffPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { new: openNew } = await searchParams;
  const result = await loadStaffPage();
  const working = result.ok ? result.data.rows.filter((row) => !row.firedOn).length : 0;
  return (
    <>
      <PageHeader
        title="Сотрудники"
        description="Все люди компании, даже без входа в систему: грузчику нужна зарплата, а вход — нет."
        hint={
          <p>
            Вход — по номеру телефона. Пароль сотрудник задаёт сам по одноразовой ссылке; его не видит никто.
            «Своя» — сотрудник работает только со своей точкой.
          </p>
        }
        badge={result.ok ? <span className="text-sm text-muted-foreground">{working} работают</span> : null}
        action={
          result.ok && result.data.canManage ? (
            <Button asChild>
              <Link href="/dashboard/staff?new=1">
                <Plus />
                Добавить сотрудника
              </Link>
            </Button>
          ) : null
        }
      />
      {result.ok ? (
        <StaffList data={result.data} today={todayInAppZone()} openNew={openNew === "1"} />
      ) : (
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      )}
    </>
  );
}
