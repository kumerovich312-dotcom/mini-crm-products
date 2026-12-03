import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { ShopSales } from "@/components/orders/shop-sales";
import { PageHeader } from "@/components/page-header";
import { todayInAppZone } from "@/lib/dates";
import { loadShopSales } from "@/modules/orders/orders.actions";

export const dynamic = "force-dynamic";

type SearchParams = { period?: string; register?: string; page?: string };

export default async function ShopSalesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const result = await loadShopSales({ period: params.period, register: params.register, page: Number(params.page) || 1 });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Продажи магазинов" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <ShopSales data={result.data} today={todayInAppZone()} />;
}
