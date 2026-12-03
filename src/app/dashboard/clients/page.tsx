import { ShieldAlert } from "lucide-react";

import { CustomersList } from "@/components/customers/customers-list";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { todayInAppZone } from "@/lib/dates";
import { loadCustomersPage } from "@/modules/customers/customers.actions";
import type { CustomerFilter } from "@/modules/customers/types";

export const dynamic = "force-dynamic";

const FILTERS: CustomerFilter[] = ["all", "debt", "vip", "tasks"];

type SearchParams = { q?: string; filter?: string; page?: string };

export default async function ClientsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const filter = FILTERS.includes(params.filter as CustomerFilter) ? (params.filter as CustomerFilter) : "all";
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const result = await loadCustomersPage({ query, filter, page });
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Клиенты" />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <CustomersList data={result.data} query={query} filter={filter} today={todayInAppZone()} />;
}
