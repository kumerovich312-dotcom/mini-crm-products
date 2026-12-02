"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Loader2, Printer, Settings2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { LabelPrintPages, LabelView, labelPrintCss, type LabelShop } from "@/components/labels/label-view";
import {
  MAX_LABELS,
  labelCountText,
  labelSizeText,
  newLabelTemplateSettings,
  sheetLayout,
  type LabelTemplateSettings,
} from "@/modules/catalog/label-templates";
import { loadLabelData, type LabelData, type LabelItem } from "@/modules/catalog/labels.actions";
import { formatQuantity } from "@/modules/catalog/variant-helpers";

const TEMPLATE_STORAGE_KEY = "labels:template";
const PREVIEW_LIMIT = 40;

const moneyFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function defaultQuantity(item: LabelItem) {
  return item.isActive ? "1" : "0";
}

function quantityOf(value: string | undefined) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 0;
}

export function LabelPrintView({ productIds }: { productIds: string[] }) {
  const [data, setData] = useState<LabelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [templateId, setTemplateId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setIsLoading(true);
      setError(null);
      try {
        const result = await loadLabelData(productIds);
        if (cancelled) return;
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setData(result.data);
        // The template this computer printed with last time, while it exists; otherwise the default one.
        const saved = window.localStorage.getItem(TEMPLATE_STORAGE_KEY);
        const templates = result.data.templates;
        setTemplateId((templates.find((template) => template.id === saved) ?? templates[0])?.id ?? null);
        setQuantities(Object.fromEntries(result.data.items.map((item) => [item.variantId, defaultQuantity(item)])));
      } catch (loadError) {
        logAppError("Label page load error", loadError);
        if (!cancelled) setError(getErrorMessage(loadError));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [productIds]);

  const template: LabelTemplateSettings =
    data?.templates.find((item) => item.id === templateId) ?? data?.templates[0] ?? newLabelTemplateSettings();
  const items = useMemo(() => data?.items ?? [], [data]);
  const labels = useMemo(
    () => items.flatMap((item) => Array.from({ length: quantityOf(quantities[item.variantId]) }, () => item)),
    [items, quantities],
  );
  const tooMany = labels.length > MAX_LABELS;
  const shop: LabelShop = { companyName: data?.companyName ?? "", currency: data?.currency ?? "KGS" };
  const layout = template.paper === "a4" ? sheetLayout(template) : null;

  function changeTemplate(id: string) {
    setTemplateId(id);
    window.localStorage.setItem(TEMPLATE_STORAGE_KEY, id);
  }

  function setAll(pick: (item: LabelItem) => number) {
    setQuantities(Object.fromEntries(items.map((item) => [item.variantId, String(pick(item))])));
  }

  return (
    <>
      <style>{labelPrintCss(template)}</style>

      <main className="mx-auto max-w-6xl space-y-6 p-4 md:p-8 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Link
              href="/dashboard/products"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-4" />К товарам
            </Link>
            <h1 className="text-2xl font-semibold tracking-tight">Печать этикеток</h1>
          </div>
          <Button onClick={() => window.print()} disabled={isLoading || labels.length === 0 || tooMany}>
            <Printer />
            Печать{labels.length > 0 ? ` (${labels.length})` : ""}
          </Button>
        </div>

        {error ? (
          <Card className="border-red-100 bg-red-50">
            <CardContent className="p-5 text-sm text-red-700">{error}</CardContent>
          </Card>
        ) : null}

        {isLoading ? (
          <Card>
            <CardContent className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
              <Loader2 className="animate-spin" />
              Загрузка товаров
            </CardContent>
          </Card>
        ) : null}

        {data ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle>Этикетка</CardTitle>
                <CardDescription>Шаблон запоминается на этом компьютере.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    className={cn(selectClassName, "w-auto min-w-72")}
                    value={templateId ?? ""}
                    aria-label="Шаблон этикетки"
                    onChange={(event) => changeTemplate(event.target.value)}
                  >
                    {data.templates.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} — {labelSizeText(item)}
                        {item.isDefault ? " (основной)" : ""}
                      </option>
                    ))}
                  </select>
                  <Button variant="outline" asChild>
                    <Link href={templateId ? `/dashboard/labels?template=${templateId}` : "/dashboard/labels"}>
                      <Settings2 />
                      Настроить этикетки
                    </Link>
                  </Button>
                </div>
                <p className="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-muted-foreground">
                  {layout
                    ? `В окне печати: бумага A4, масштаб 100 %, поля — нет, колонтитулы выключить. Лист — самоклеящийся, ${labelCountText(layout.perSheet)} ${labelSizeText({ ...template, paper: "roll" })}.`
                    : `В окне печати: принтер этикеток, размер бумаги ${labelSizeText(template)}, масштаб 100 %, поля — нет.`}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                <div className="space-y-1.5">
                  <CardTitle>Сколько печатать</CardTitle>
                  <CardDescription>
                    Этикеток: {labels.length}
                    {tooMany ? ` — слишком много, можно не больше ${MAX_LABELS} за раз` : ""}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAll(() => 1)}>
                    По 1
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setAll((item) => Math.max(0, Math.ceil(item.stock)))}>
                    По остатку
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setAll(() => 0)}>
                    Обнулить
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full min-w-[720px] border-collapse text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Товар</th>
                        <th className="px-3 py-2 font-medium">Артикул</th>
                        <th className="px-3 py-2 font-medium">Штрих-код</th>
                        <th className="px-3 py-2 text-right font-medium">Цена</th>
                        <th className="px-3 py-2 text-right font-medium">Остаток</th>
                        <th className="w-28 px-3 py-2 font-medium">Этикеток</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, index) => {
                        const firstOfProduct = index === 0 || items[index - 1].productId !== item.productId;
                        return (
                          <tr
                            key={item.variantId}
                            className={cn(firstOfProduct && "border-t", !item.isActive && "text-muted-foreground")}
                          >
                            <td className="px-3 py-1.5">
                              {firstOfProduct ? <span className="font-medium">{item.productName}</span> : null}
                              {item.variantTitle ? (
                                <span className={cn(firstOfProduct && "ml-2", "text-muted-foreground")}>
                                  {item.variantTitle}
                                </span>
                              ) : null}
                              {!item.isActive ? <span className="ml-2 text-xs">не в продаже</span> : null}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-xs">{item.sku}</td>
                            <td className="px-3 py-1.5 font-mono text-xs">{item.barcode}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{moneyFormat.format(item.price)}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{formatQuantity(item.stock)}</td>
                            <td className="px-3 py-1.5">
                              <Input
                                className="h-8 w-20"
                                inputMode="numeric"
                                value={quantities[item.variantId] ?? ""}
                                aria-label={`Этикеток для ${item.productName} ${item.variantTitle}`.trim()}
                                onChange={(event) =>
                                  setQuantities((current) => ({
                                    ...current,
                                    [item.variantId]: event.target.value.replace(/\D/g, "").slice(0, 4),
                                  }))
                                }
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Предпросмотр</CardTitle>
                <CardDescription>
                  В натуральную величину
                  {labels.length > PREVIEW_LIMIT ? `, первые ${PREVIEW_LIMIT} из ${labels.length}` : ""}.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {labels.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Укажите, сколько этикеток печатать.</p>
                ) : (
                  <div className="flex flex-wrap gap-3 rounded-lg bg-slate-100 p-4">
                    {labels.slice(0, PREVIEW_LIMIT).map((item, index) => (
                      <div key={index} className="shadow-sm ring-1 ring-slate-300">
                        <LabelView item={item} template={template} shop={shop} />
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        ) : null}
      </main>

      {/* Only this part is printed. */}
      <div className="hidden print:block">
        {!tooMany ? <LabelPrintPages labels={labels} template={template} shop={shop} /> : null}
      </div>
    </>
  );
}
