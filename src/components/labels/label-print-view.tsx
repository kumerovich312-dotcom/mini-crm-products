"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Loader2, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { barRuns, barcodePattern } from "@/lib/barcode";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  LABEL_FORMATS,
  MAX_LABELS,
  labelFormat,
  type LabelFormat,
  type LabelFormatId,
} from "@/modules/catalog/label-formats";
import { loadLabelData, type LabelData, type LabelItem } from "@/modules/catalog/labels.actions";
import { formatQuantity } from "@/modules/catalog/variant-helpers";

const FORMAT_STORAGE_KEY = "labels:format";
const PREVIEW_LIMIT = 40;
const CURRENCY_LABELS: Record<string, string> = { KGS: "сом", KZT: "₸", USD: "$", EUR: "€" };

const moneyFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
// One label
// ---------------------------------------------------------------------------

function BarcodeBars({ code, heightMm }: { code: string; heightMm: number }) {
  const pattern = barcodePattern(code);
  if (!pattern) {
    return (
      <div className="flex items-center justify-center border border-dashed text-center" style={{ height: `${heightMm}mm` }}>
        Неверный штрих-код
      </div>
    );
  }
  const width = pattern.quietLeft + pattern.modules.length + pattern.quietRight;
  return (
    <>
      <svg
        viewBox={`0 0 ${width} 1`}
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        style={{ display: "block", width: "100%", height: `${heightMm}mm` }}
        role="img"
        aria-label={`Штрих-код ${pattern.text}`}
      >
        {barRuns(pattern).map(([x, w]) => (
          <rect key={x} x={x} y={0} width={w} height={1} fill="#000" />
        ))}
      </svg>
      <div className="text-center font-mono leading-none" style={{ letterSpacing: "0.08em", marginTop: "0.4mm" }}>
        {pattern.text}
      </div>
    </>
  );
}

type LabelOptions = { showPrice: boolean; showCompany: boolean; companyName: string; currency: string };

function Label({ item, format, options }: { item: LabelItem; format: LabelFormat; options: LabelOptions }) {
  const padding = format.widthMm <= 30 ? 1 : format.widthMm <= 40 ? 1.2 : 1.5;
  return (
    <div
      className="flex flex-col overflow-hidden bg-white text-black"
      style={{
        width: `${format.widthMm}mm`,
        height: `${format.heightMm}mm`,
        padding: `${padding}mm`,
        fontSize: `${format.fontPt}pt`,
        lineHeight: 1.15,
      }}
    >
      {options.showCompany ? (
        <div className="truncate font-semibold uppercase" style={{ fontSize: `${format.fontPt * 0.85}pt` }}>
          {options.companyName}
        </div>
      ) : null}
      <div
        className="font-medium"
        style={{
          display: "-webkit-box",
          WebkitLineClamp: format.nameLines,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          wordBreak: "break-word",
        }}
      >
        {item.productName}
      </div>
      <div className="flex items-baseline justify-between gap-1">
        <span className="min-w-0 truncate">{item.variantTitle}</span>
        {options.showPrice ? (
          <span className="shrink-0 whitespace-nowrap font-bold" style={{ fontSize: `${format.pricePt}pt` }}>
            {moneyFormat.format(item.price)} {CURRENCY_LABELS[options.currency] ?? options.currency}
          </span>
        ) : null}
      </div>
      {format.showSku ? (
        <div className="truncate font-mono" style={{ fontSize: `${format.fontPt * 0.9}pt` }}>
          {item.sku}
        </div>
      ) : null}
      <div className="mt-auto">
        <BarcodeBars code={item.barcode} heightMm={format.barcodeHeightMm} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Print layout: one label per page on a label printer, 24 per A4 sheet otherwise
// ---------------------------------------------------------------------------

function printCss(format: LabelFormat) {
  const page = format.sheet ? "A4 portrait" : `${format.widthMm}mm ${format.heightMm}mm`;
  return `
@page { size: ${page}; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  .label-page { break-after: page; page-break-after: always; overflow: hidden; }
  .label-page:last-child { break-after: auto; page-break-after: auto; }
}`;
}

function PrintPages({ labels, format, options }: { labels: LabelItem[]; format: LabelFormat; options: LabelOptions }) {
  if (!format.sheet) {
    return (
      <>
        {labels.map((item, index) => (
          <div key={index} className="label-page" style={{ width: `${format.widthMm}mm`, height: `${format.heightMm}mm` }}>
            <Label item={item} format={format} options={options} />
          </div>
        ))}
      </>
    );
  }
  const perSheet = format.sheet.columns * format.sheet.rows;
  const sheets: LabelItem[][] = [];
  for (let start = 0; start < labels.length; start += perSheet) sheets.push(labels.slice(start, start + perSheet));
  return (
    <>
      {sheets.map((sheet, index) => (
        <div
          key={index}
          className="label-page"
          style={{
            width: "210mm",
            height: "296mm",
            paddingTop: `${format.sheet?.topMm ?? 0}mm`,
            display: "grid",
            gridTemplateColumns: `repeat(${format.sheet?.columns ?? 1}, ${format.widthMm}mm)`,
            gridAutoRows: `${format.heightMm}mm`,
          }}
        >
          {sheet.map((item, cell) => (
            <Label key={cell} item={item} format={format} options={options} />
          ))}
        </div>
      ))}
    </>
  );
}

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
  const [formatId, setFormatId] = useState<LabelFormatId>("58x40");
  const [showPrice, setShowPrice] = useState(true);
  const [showCompany, setShowCompany] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem(FORMAT_STORAGE_KEY);
    if (saved && LABEL_FORMATS.some((format) => format.id === saved)) setFormatId(saved as LabelFormatId);
  }, []);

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

  const format = labelFormat(formatId);
  const items = useMemo(() => data?.items ?? [], [data]);
  const labels = useMemo(
    () => items.flatMap((item) => Array.from({ length: quantityOf(quantities[item.variantId]) }, () => item)),
    [items, quantities],
  );
  const tooMany = labels.length > MAX_LABELS;
  const options: LabelOptions = {
    showPrice,
    showCompany,
    companyName: data?.companyName ?? "",
    currency: data?.currency ?? "KGS",
  };

  function changeFormat(id: LabelFormatId) {
    setFormatId(id);
    window.localStorage.setItem(FORMAT_STORAGE_KEY, id);
  }

  function setAll(pick: (item: LabelItem) => number) {
    setQuantities(Object.fromEntries(items.map((item) => [item.variantId, String(pick(item))])));
  }

  return (
    <>
      <style>{printCss(format)}</style>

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
                <CardDescription>Размер запоминается на этом компьютере.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  <select
                    className={cn(selectClassName, "w-auto min-w-72")}
                    value={formatId}
                    aria-label="Размер этикетки"
                    onChange={(event) => changeFormat(event.target.value as LabelFormatId)}
                  >
                    {LABEL_FORMATS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} — {item.hint}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={showPrice} onCheckedChange={setShowPrice} />
                    Цена
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={showCompany} onCheckedChange={setShowCompany} />
                    Название магазина
                  </label>
                </div>
                <p className="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-muted-foreground">
                  {format.sheet
                    ? "В окне печати: бумага A4, масштаб 100 %, поля — нет, колонтитулы выключить. Лист — самоклеящийся, 24 этикетки 70 × 37 мм."
                    : `В окне печати: принтер этикеток, размер бумаги ${format.widthMm} × ${format.heightMm} мм, масштаб 100 %, поля — нет.`}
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
                        <Label item={item} format={format} options={options} />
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
        {!tooMany ? <PrintPages labels={labels} format={format} options={options} /> : null}
      </div>
    </>
  );
}
