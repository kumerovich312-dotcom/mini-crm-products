import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { OrderForm } from "@/components/orders/order-form";
import { PageHeader } from "@/components/page-header";
import { loadOrderForm } from "@/modules/orders/orders.actions";

export const dynamic = "force-dynamic";

export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadOrderForm({ id });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Заказ" back={{ href: `/dashboard/orders/${id}`, label: "Заказ" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <OrderForm data={result.data} />;
}
