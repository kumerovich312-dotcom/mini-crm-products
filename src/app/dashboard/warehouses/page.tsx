import Link from "next/link";
import { Plus, ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { WarehousesManager } from "@/components/stock/warehouses-manager";
import { loadWarehousesPage } from "@/modules/stock/warehouses.actions";

export const dynamic = "force-dynamic";

export default async function WarehousesPage({ searchParams }: { searchParams: Promise<{ new?: string; from?: string }> }) {
  const { new: openNew, from } = await searchParams;
  const result = await loadWarehousesPage();
  const back = from === "settings" ? { href: "/dashboard/settings", label: "Настройки" } : { href: "/dashboard/stock", label: "Остатки" };
  return (
    <>
      <PageHeader
        title="Склады и точки"
        back={back}
        description="Магазины, склады и пункты выдачи. Порядок здесь — порядок колонок в «Остатках»."
        action={
          result.ok && result.data.canManage ? (
            // On a phone the same button is under the list of points: here it would sit alone on a second row.
            <Button asChild className="hidden sm:inline-flex">
              <Link href={`/dashboard/warehouses?new=1${from ? `&from=${from}` : ""}`}>
                <Plus />
                Добавить точку
              </Link>
            </Button>
          ) : null
        }
      />
      {result.ok ? (
        <WarehousesManager
          rows={result.data.rows}
          canManage={result.data.canManage}
          canSeeCost={result.data.canSeeCost}
          currency={result.data.currency}
          openNew={openNew === "1"}
        />
      ) : (
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      )}
    </>
  );
}
