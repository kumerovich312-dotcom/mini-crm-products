import Link from "next/link";
import { ArrowRight, History, ShieldAlert } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { listAuditEntries, type AuditLogEntry } from "@/modules/audit/queries";
import { ActionError, requirePermission } from "@/server/context";

export const dynamic = "force-dynamic";

const TIME_ZONE = process.env.APP_TIME_ZONE || "Asia/Bishkek";

const ENTITY_LABELS: Record<string, string> = {
  product: "Товар",
  category: "Категория",
  custom_field: "Поле",
  import: "Импорт",
  company: "Компания",
  label_template: "Этикетка",
  synonym_group: "Синонимы",
  warehouse: "Склад",
  stock_document: "Документ склада",
  employee: "Сотрудник",
  cash_shift: "Смена",
  money_account: "Счёт",
  money_category: "Статья",
  money_operation: "Операция",
  supplier: "Поставщик",
  payroll_period: "Зарплата",
  customer: "Клиент",
  order: "Заказ",
  pos_register: "Касса",
  pos_display: "Экран покупателя",
  payment_method: "Способ оплаты",
  ai_description_run: "Описания с ИИ",
};

const FIELD_LABELS: Record<string, string> = {
  name: "Название",
  sku: "Артикул",
  price: "Цена",
  stock: "Остаток",
  status: "Статус",
  category_id: "Категория",
  description: "Описание",
  keywords: "Ключевые слова",
  is_visible_in_api: "Для бота",
  show_on_site: "На сайте",
  short_description: "Краткое описание",
  ai_unchecked_at: "Метка «ИИ · проверить»",
  compare_at_price: "Старая цена",
  main: "Главное фото",
  option: "Вариант фото",
  file: "Файл",
  copiedFrom: "Копия товара",
  code: "Код",
  sort_order: "Порядок",
  is_active: "Активна",
  key: "Ключ",
  field_type: "Тип поля",
  categories: "Категории",
  words: "Слова",
  unit: "Единица",
  options: "Значения списка",
  variants: "Варианты",
  is_required: "Обязательное",
  slug: "Адрес страницы",
  parent: "Где находится",
  image_path: "Картинка",
  logo_path: "Логотип",
  seo_title: "SEO-заголовок",
  seo_description: "SEO-описание",
  sku_prefix: "Префикс артикула",
  sku_random_digits: "Цифр в артикуле",
  sku_number_digits: "Цифр в номере артикула",
  sku_next_number: "Следующий номер артикула",
  variant_sku_mode: "Артикулы вариантов",
  barcodes: "Штрих-коды",
  paper: "Бумага",
  widthMm: "Ширина, мм",
  heightMm: "Высота, мм",
  paddingMm: "Отступ, мм",
  align: "Выравнивание",
  showCompany: "Название магазина",
  showName: "Название товара",
  nameLines: "Строк названия",
  showVariant: "Вариант",
  showPrice: "Цена",
  showSku: "Артикул",
  showBarcode: "Штрих-код",
  showBarcodeDigits: "Цифры штрих-кода",
  fontPt: "Шрифт, пт",
  pricePt: "Шрифт цены, пт",
  barcodeHeightMm: "Высота штрих-кода, мм",
  isDefault: "Основной",
  currency: "Валюта",
};

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  timeZone: TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "да" : "нет";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** "Цена: 1000 → 1200" lines for update entries. Ids and long texts are shown only as "изменено". */
function describeChanges(entry: AuditLogEntry): string[] {
  const changes = entry.details?.changes;
  if (!changes || typeof changes !== "object") return [];
  return Object.entries(changes as Record<string, unknown>).map(([key, change]) => {
    const label = FIELD_LABELS[key] ?? key;
    if (key.endsWith("_id") || key.endsWith("_path") || !change || typeof change !== "object" || !("from" in change)) return `${label}: изменено`;
    const { from, to } = change as { from: unknown; to: unknown };
    return `${label}: ${formatValue(from)} → ${formatValue(to)}`;
  });
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ before?: string }> }) {
  let companyId: string;
  try {
    ({ companyId } = await requirePermission("audit.view"));
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    return <EmptyState icon={ShieldAlert} title="Нет доступа" description={error.message} />;
  }

  const { before } = await searchParams;
  const beforeId = before && /^\d{1,15}$/.test(before) ? Number(before) : null;
  const { entries, hasMore } = await listAuditEntries(companyId, beforeId);

  return (
    <>
      <PageHeader
        title="Журнал действий"
        description="Кто и когда менял товары, категории, поля и настройки. Записи нельзя изменить или удалить."
        action={
          beforeId ? (
            <Button asChild variant="outline">
              <Link href="/dashboard/audit">К последним записям</Link>
            </Button>
          ) : null
        }
      />

      {entries.length === 0 ? (
        <EmptyState
          icon={History}
          title="Записей пока нет"
          description="Здесь появятся изменения товаров, категорий, полей, импорты и смена настроек."
        />
      ) : (
        <Card>
          <CardContent className="divide-y p-0">
            {entries.map((entry) => {
              const changes = describeChanges(entry);
              return (
                // A phone and a tablet: when and who share the first line, what was done goes under them at full
                // width. From 1024 it is one row — when, what, who.
                <div
                  key={entry.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 px-4 py-3 sm:px-5 lg:flex lg:items-start lg:gap-4 lg:py-4"
                >
                  <div className="whitespace-nowrap text-xs text-muted-foreground lg:w-40 lg:shrink-0 lg:text-sm">
                    {dateFormat.format(new Date(entry.created_at))}
                  </div>
                  <div className="order-last col-span-2 min-w-0 space-y-1 lg:order-none lg:flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap sm:items-baseline">
                      <Badge className="shrink-0">{ENTITY_LABELS[entry.entity_type] ?? entry.entity_type}</Badge>
                      <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{entry.summary}</p>
                    </div>
                    {changes.length > 0 ? (
                      <ul className="space-y-0.5 text-xs text-muted-foreground">
                        {changes.map((line) => (
                          <li key={line} className="break-words">
                            {line}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <div className="text-right text-xs text-muted-foreground max-lg:truncate lg:w-36 lg:shrink-0 lg:text-sm xl:w-48">{entry.actor_name}</div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {hasMore ? (
        <div className="mt-4 flex justify-center">
          <Button asChild variant="outline">
            <Link href={`/dashboard/audit?before=${entries[entries.length - 1].id}`}>
              Более ранние записи
              <ArrowRight />
            </Link>
          </Button>
        </div>
      ) : null}
    </>
  );
}
