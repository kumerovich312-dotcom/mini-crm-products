import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RolesMatrix } from "@/components/settings/roles-matrix";
import { loadRoleRights } from "@/modules/company/roles.actions";

export const dynamic = "force-dynamic";

export default async function RolesPage() {
  const result = await loadRoleRights();
  return (
    <>
      <PageHeader
        title="Роли и права"
        back={{ href: "/dashboard/settings", label: "Настройки" }}
        description="Строка — действие, колонка — роль. Галочка — роль может это делать."
      />
      {result.ok ? (
        <RolesMatrix canEdit={result.data.canEdit} overrides={result.data.overrides} />
      ) : (
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      )}
    </>
  );
}
