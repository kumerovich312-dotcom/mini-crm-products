import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { OrdersBoard } from "@/components/orders/orders-board";
import { PageHeader } from "@/components/page-header";
import { loadOrdersBoard } from "@/modules/orders/orders.actions";

export const dynamic = "force-dynamic";

type Search = { view?: string; q?: string; channel?: string; manager?: string; status?: string; page?: string };

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const result = await loadOrdersBoard({
    view: params.view,
    query: params.q,
    channel: params.channel,
    manager: params.manager,
    status: params.status,
    page: Number(params.page) || 1,
  });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Заказы" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <OrdersBoard data={result.data} />;
}
