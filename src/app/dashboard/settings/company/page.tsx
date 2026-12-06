import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CompanyForm } from "@/components/settings/company-form";
import { getCompanySettings } from "@/modules/company/settings.actions";

export const dynamic = "force-dynamic";

const BACK = { href: "/dashboard/settings", label: "Настройки" };

export default async function CompanySettingsPage() {
  const result = await getCompanySettings();
  if (!result.ok || !result.data.canManage) {
    return (
      <>
        <PageHeader title="Компания" back={BACK} />
        <EmptyState
          icon={ShieldAlert}
          title="Нет доступа"
          description={result.ok ? "Название, логотип и валюту меняют владелец и администратор." : result.error}
        />
      </>
    );
  }
  const { company, logoUrl } = result.data;
  return (
    <div className="max-w-[860px]">
      <PageHeader title="Компания" back={BACK} />
      <CompanyForm companyId={company.id} name={company.name} currency={company.currency} logoUrl={logoUrl} />
    </div>
  );
}
