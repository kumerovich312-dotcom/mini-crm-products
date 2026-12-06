import { headers } from "next/headers";
import { ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RegistersSettings } from "@/components/pos/registers-settings";
import { loadRegistersPage } from "@/modules/pos/registers.actions";

export const dynamic = "force-dynamic";

/** The address to type on the shop computer: «https://crm.example.kg/kassa». */
async function kassaAddress(): Promise<string> {
  const list = await headers();
  const host = list.get("x-forwarded-host") ?? list.get("host");
  if (!host) return "/kassa";
  const proto = list.get("x-forwarded-proto")?.split(",")[0]?.trim() || (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https");
  return `${proto}://${host}/kassa`;
}

export default async function RegistersSettingsPage() {
  const [result, address] = await Promise.all([loadRegistersPage(), kassaAddress()]);
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Кассы и экран покупателя" back={{ href: "/dashboard/settings", label: "Настройки" }} />
        <EmptyState icon={ShieldAlert} title="Нет доступа" description={result.error} />
      </>
    );
  }
  return <RegistersSettings data={result.data} kassaAddress={address} />;
}
