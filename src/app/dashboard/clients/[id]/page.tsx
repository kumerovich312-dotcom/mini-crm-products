import { ShieldAlert } from "lucide-react";

import { CustomerCardView } from "@/components/customers/customer-card";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { loadCustomerCard } from "@/modules/customers/customers.actions";

export const dynamic = "force-dynamic";

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadCustomerCard(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Клиент" back={{ href: "/dashboard/clients", label: "Клиенты" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <CustomerCardView key={result.data.id} data={result.data} />;
}
