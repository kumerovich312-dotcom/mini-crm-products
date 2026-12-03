import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { OrderCardView } from "@/components/orders/order-card";
import { PageHeader } from "@/components/page-header";
import { loadOrderPage } from "@/modules/orders/orders.actions";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadOrderPage(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Заказ" back={{ href: "/dashboard/orders", label: "Заказы" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <OrderCardView data={result.data} />;
}
