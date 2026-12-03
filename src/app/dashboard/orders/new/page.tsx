import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { OrderForm } from "@/components/orders/order-form";
import { PageHeader } from "@/components/page-header";
import { loadOrderForm } from "@/modules/orders/orders.actions";

export const dynamic = "force-dynamic";

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const { customer } = await searchParams;
  const result = await loadOrderForm({ customerId: customer ?? null });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Новый заказ" back={{ href: "/dashboard/orders", label: "Заказы" }} />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <OrderForm data={result.data} />;
}
