import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { NumberingForm } from "@/components/settings/numbering-form";
import { getCompanySettings } from "@/modules/company/settings.actions";

export const dynamic = "force-dynamic";

const BACK = { href: "/dashboard/settings", label: "Настройки" };

export default async function NumberingSettingsPage() {
  const result = await getCompanySettings();
  if (!result.ok || !result.data.canManage) {
    return (
      <>
        <PageHeader title="Артикулы и штрих-коды" back={BACK} />
        <EmptyState
          icon={ShieldAlert}
          title="Нет доступа"
          description={result.ok ? "Правило артикулов меняют владелец и администратор." : result.error}
        />
      </>
    );
  }
  return (
    <div className="max-w-[860px]">
      <PageHeader title="Артикулы и штрих-коды" back={BACK} />
      <NumberingForm company={result.data.company} />
    </div>
  );
}
