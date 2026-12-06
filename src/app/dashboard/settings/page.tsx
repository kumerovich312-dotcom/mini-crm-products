import Link from "next/link";
import { Barcode, Bot, Building2, ChevronRight, FolderTree, ListChecks, Monitor, Settings, ShieldCheck, Store, Wallet, type LucideIcon } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SupportLine } from "@/components/settings/support-line";
import { cn } from "@/lib/utils";
import { loadSettingsOverview } from "@/modules/company/settings.actions";

export const dynamic = "force-dynamic";

type Row = { href: string; icon: LucideIcon; title: string; text: string; value?: string; tone?: "ok" };

function plural(count: number, one: string, few: string, many: string) {
  const tens = count % 100;
  const ones = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  return ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
}

/** A group of settings: each row opens its own short page and shows what is set now. */
function Section({ title, rows }: { title: string; rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">{title}</h2>
      <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
        {rows.map((row) => (
          <Link
            key={row.href}
            href={row.href}
            className="group flex items-center gap-3.5 border-t px-4 py-3 transition-colors first:border-t-0 hover:bg-slate-50"
          >
            <span className="flex size-[38px] shrink-0 items-center justify-center rounded-[10px] bg-blue-50 text-primary">
              <row.icon className="size-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[15px] font-semibold">{row.title}</b>
              {/* On a phone the value on the right is hidden, so the description may take two lines instead of being cut. */}
              <small className="block text-[13px] text-muted-foreground max-sm:line-clamp-2 sm:truncate">{row.text}</small>
            </span>
            {row.value ? (
              <span className={cn("max-w-[45%] truncate text-right text-sm text-slate-700 max-sm:hidden", row.tone === "ok" && "font-semibold text-emerald-600")}>
                {row.value}
              </span>
            ) : null}
            <ChevronRight className="size-[18px] shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5" />
          </Link>
        ))}
      </div>
    </section>
  );
}

export default async function SettingsPage() {
  const result = await loadSettingsOverview();
  if (!result.ok) {
    return (
      <>
        <PageHeader title="Настройки" />
        <EmptyState icon={Settings} title="Настройки не открылись" description={result.error} />
      </>
    );
  }
  const data = result.data;

  const shop: Row[] = [];
  if (data.canManage) {
    shop.push({
      href: "/dashboard/settings/company",
      icon: Building2,
      title: "Компания",
      text: "Название, логотип и валюта",
      value: `${data.company.name} · ${data.company.unit}`,
    });
  }
  if (data.points !== null) {
    shop.push({
      href: "/dashboard/warehouses?from=settings",
      icon: Store,
      title: "Точки и склады",
      text: "Где лежит товар и где продают",
      value: `${data.points} ${plural(data.points, "точка", "точки", "точек")}`,
    });
  }
  if (data.tills) {
    const { registers, qr } = data.tills;
    shop.push({
      href: "/dashboard/settings/registers",
      icon: Monitor,
      title: "Кассы и экран покупателя",
      text: "Компьютеры касс и QR для оплаты",
      value: `${registers > 0 ? `${registers} ${plural(registers, "касса", "кассы", "касс")}` : "касс пока нет"} · ${qr ? "QR загружен" : "QR не загружен"}`,
      tone: registers > 0 && qr ? "ok" : undefined,
    });
  }

  const team: Row[] = [
    {
      href: "/dashboard/settings/roles",
      icon: ShieldCheck,
      title: "Роли и права",
      text: "Кто что может делать в системе",
      value: `${data.roles} ${plural(data.roles, "роль", "роли", "ролей")}`,
    },
  ];
  if (data.telegram) {
    const { linked, staff } = data.telegram;
    team.push({
      href: "/dashboard/staff",
      icon: Bot,
      title: "Telegram-бот сотрудников",
      text: "Подключается в карточке сотрудника",
      value: linked > 0 ? `подключён у ${linked} из ${staff}` : "никто не подключён",
    });
  }

  const goods: Row[] = [];
  if (data.canManage) {
    goods.push({
      href: "/dashboard/settings/numbering",
      icon: Barcode,
      title: "Артикулы и штрих-коды",
      text: "Как система нумерует новые товары",
      value: `следующий ${data.nextSku}`,
    });
  }
  if (data.catalog) {
    goods.push(
      { href: "/dashboard/categories", icon: FolderTree, title: "Категории", text: "Дерево категорий товаров" },
      { href: "/dashboard/custom-fields", icon: ListChecks, title: "Характеристики", text: "Свои поля товаров: размер, объём, цвет, память" },
    );
  }
  if (data.money) {
    goods.push({
      href: "/dashboard/money/operations?settings=1",
      icon: Wallet,
      title: "Способы оплаты и статьи",
      text: "Наличные, безналичные, статьи расходов, смены",
    });
  }

  return (
    <div className="max-w-[860px]">
      <PageHeader title="Настройки" />
      <div className="space-y-5">
        <Section title="Магазин" rows={shop} />
        <Section title="Команда" rows={team} />
        <Section title="Товары и деньги" rows={goods} />
      </div>
      {data.canManage ? <SupportLine code={data.company.code} id={data.company.id} /> : null}
    </div>
  );
}
