import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { SuppliersList } from "@/components/money/suppliers-list";
import { PageHeader } from "@/components/page-header";
import { loadSuppliersPage } from "@/modules/money/suppliers.actions";

export const dynamic = "force-dynamic";

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { new: openNew } = await searchParams;
  const result = await loadSuppliersPage();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Поставщики" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <SuppliersList data={result.data} openNew={openNew === "1"} />;
}
