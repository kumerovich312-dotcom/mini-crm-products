import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { SupplierCardView } from "@/components/money/supplier-card";
import { PageHeader } from "@/components/page-header";
import { loadSupplierCard } from "@/modules/money/suppliers.actions";

export const dynamic = "force-dynamic";

export default async function SupplierPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadSupplierCard(id);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Поставщик" back={{ href: "/dashboard/suppliers", label: "Поставщики" }} />
        <EmptyState icon={ShieldAlert} title="Не открылось" description={result.error} />
      </>
    );
  }
  return <SupplierCardView data={result.data} />;
}
