"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Copy, Loader2, Plus, RotateCcw, Save, Star, Trash2, Wand2 } from "lucide-react";

import { LabelView, type LabelContent, type LabelShop } from "@/components/labels/label-view";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { barcodePattern } from "@/lib/barcode";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  LABEL_LIMITS,
  LABEL_SIZE_PRESETS,
  MAX_LABEL_TEMPLATES,
  formatMm,
  labelCountText,
  labelSizeText,
  labelTemplateProblem,
  newLabelTemplateSettings,
  recommendedForSize,
  sheetLayout,
  type LabelNumberField,
  type LabelTemplate,
  type LabelTemplateSettings,
} from "@/modules/catalog/label-templates";
import {
  deleteLabelTemplate,
  loadLabelTemplates,
  saveLabelTemplate,
  type LabelTemplatesData,
} from "@/modules/catalog/label-templates.actions";

// The label designer: every shop keeps a few label templates (small items, big boxes, A4 sheets)
// and picks one when printing. The preview is drawn by the same component that prints.

const PX_PER_MM = 96 / 25.4;
const SHEET_PX_PER_MM = 0.55;
/** Thinnest barcode bar below which a 203 dpi thermal printer (0.125 mm a dot) prints unevenly. */
const MIN_BAR_MM = 0.2;

const NUMBER_FIELDS = Object.keys(LABEL_LIMITS) as LabelNumberField[];
const SETTING_KEYS = Object.keys(newLabelTemplateSettings()) as Array<keyof LabelTemplateSettings>;

type ShowKey = "showCompany" | "showName" | "showVariant" | "showPrice" | "showSku" | "showBarcode";

const ELEMENTS: Array<{ key: ShowKey; label: string }> = [
  { key: "showCompany", label: "Название магазина" },
  { key: "showName", label: "Название товара" },
  { key: "showVariant", label: "Вариант (размер, цвет, объём)" },
  { key: "showPrice", label: "Цена" },
  { key: "showSku", label: "Артикул" },
  { key: "showBarcode", label: "Штрих-код" },
];

/** The form keeps numbers as typed ("52,5"), the label is drawn from parsed ones. */
type Draft = Omit<LabelTemplateSettings, LabelNumberField> &
  Record<LabelNumberField, string> & { isDefault: boolean };

type SampleId = "long" | "short";

/** shortLabel: for a phone, where the switch shares a row with the card's title. */
function samples(skuPrefix: string): Record<SampleId, { label: string; shortLabel: string; item: LabelContent }> {
  const prefix = skuPrefix || "ART";
  return {
    long: {
      label: "Длинное название",
      shortLabel: "Длинное",
      item: {
        productName: "Чайник электрический стеклянный, с подсветкой и выбором температуры, 2200 Вт",
        variantTitle: "1,7 л / чёрный",
        sku: `${prefix}-0124-17`,
        barcode: "2000000000015",
        price: 12500,
      },
    },
    short: {
      label: "Короткое",
      shortLabel: "Короткое",
      item: { productName: "Скотч", variantTitle: "", sku: `${prefix}-0125`, barcode: "2000000000022", price: 150 },
    },
  };
}

function toDraft(template: LabelTemplateSettings, isDefault: boolean): Draft {
  return {
    name: template.name,
    paper: template.paper,
    align: template.align,
    showCompany: template.showCompany,
    showName: template.showName,
    showVariant: template.showVariant,
    showPrice: template.showPrice,
    showSku: template.showSku,
    showBarcode: template.showBarcode,
    showBarcodeDigits: template.showBarcodeDigits,
    widthMm: formatMm(template.widthMm),
    heightMm: formatMm(template.heightMm),
    paddingMm: formatMm(template.paddingMm),
    nameLines: String(template.nameLines),
    fontPt: formatMm(template.fontPt),
    pricePt: formatMm(template.pricePt),
    barcodeHeightMm: formatMm(template.barcodeHeightMm),
    isDefault,
  };
}

function parseNumber(text: string) {
  const value = text.trim().replace(",", ".");
  return value === "" ? Number.NaN : Number(value);
}

function toSettings(draft: Draft): LabelTemplateSettings {
  return {
    name: draft.name.trim(),
    paper: draft.paper,
    align: draft.align,
    showCompany: draft.showCompany,
    showName: draft.showName,
    showVariant: draft.showVariant,
    showPrice: draft.showPrice,
    showSku: draft.showSku,
    showBarcode: draft.showBarcode,
    showBarcodeDigits: draft.showBarcodeDigits,
    widthMm: parseNumber(draft.widthMm),
    heightMm: parseNumber(draft.heightMm),
    paddingMm: parseNumber(draft.paddingMm),
    nameLines: parseNumber(draft.nameLines),
    fontPt: parseNumber(draft.fontPt),
    pricePt: parseNumber(draft.pricePt),
    barcodeHeightMm: parseNumber(draft.barcodeHeightMm),
  };
}

function sameDraft(first: Draft, second: Draft) {
  const a = toSettings(first);
  const b = toSettings(second);
  return first.isDefault === second.isDefault && SETTING_KEYS.every((key) => a[key] === b[key]);
}

function numberOk(field: LabelNumberField, value: number) {
  const { min, max } = LABEL_LIMITS[field];
  return Number.isFinite(value) && value >= min && value <= max;
}

/** What the preview draws while a number is half-typed: empty ones keep the last good value, others are pulled into range. */
function previewSettings(settings: LabelTemplateSettings, fallback: LabelTemplateSettings): LabelTemplateSettings {
  const result = { ...settings };
  for (const field of NUMBER_FIELDS) {
    const { min, max } = LABEL_LIMITS[field];
    const value = Number.isFinite(settings[field]) ? settings[field] : fallback[field];
    result[field] = Math.min(max, Math.max(min, value));
  }
  result.nameLines = Math.round(result.nameLines);
  return result;
}

function sortTemplates(templates: LabelTemplate[]) {
  return [...templates].sort(
    (first, second) => Number(second.isDefault) - Number(first.isDefault) || first.name.localeCompare(second.name, "ru"),
  );
}

function freeName(base: string, templates: LabelTemplate[]) {
  const names = new Set(templates.map((template) => template.name));
  if (!names.has(base)) return base;
  for (let number = 2; ; number += 1) {
    const name = `${base} ${number}`;
    if (!names.has(name)) return name;
  }
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-sm font-semibold text-slate-900">{children}</h2>;
}

/** A4 sheet in miniature: where the labels sit. */
function SheetDiagram({ template }: { template: LabelTemplateSettings }) {
  const layout = sheetLayout(template);
  const k = SHEET_PX_PER_MM;
  return (
    <div className="relative bg-white shadow-sm ring-1 ring-slate-300" style={{ width: 210 * k, height: 297 * k }}>
      <div
        className="absolute grid"
        style={{
          left: layout.marginLeftMm * k,
          top: layout.marginTopMm * k,
          gridTemplateColumns: `repeat(${layout.columns}, ${template.widthMm * k}px)`,
          gridAutoRows: `${template.heightMm * k}px`,
        }}
      >
        {Array.from({ length: layout.perSheet }, (_, index) => (
          <div key={index} className="border border-blue-300 bg-blue-50" />
        ))}
      </div>
    </div>
  );
}

export function LabelDesigner() {
  const [data, setData] = useState<LabelTemplatesData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** null: a new template not saved yet. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The draft as it was opened: tells whether there are unsaved changes. */
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sampleId, setSampleId] = useState<SampleId>("long");
  const [overflows, setOverflows] = useState(false);
  const labelRef = useRef<HTMLDivElement>(null);
  /**
   * The grey stage the enlarged label sits on: the label is enlarged to fit its width and a height limit.
   * The limit comes from the stage's classes (--label-max-h): lower where the preview is pinned above the settings.
   */
  const [stage, setStage] = useState({ width: 0, maxHeight: 320 });
  const observeStage = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const maxHeight = Number.parseFloat(getComputedStyle(element).getPropertyValue("--label-max-h")) || 320;
      setStage((current) => (current.width === width && current.maxHeight === maxHeight ? current : { width, maxHeight }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function open(template: LabelTemplate) {
    const next = toDraft(template, template.isDefault);
    setSelectedId(template.id);
    setDraft(next);
    setBaseline(next);
    setError(null);
  }

  function openNew(next: Draft) {
    setSelectedId(null);
    setDraft(next);
    setBaseline(next);
    setError(null);
    setMessage(null);
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await loadLabelTemplates();
        if (cancelled) return;
        if (!result.ok) {
          setLoadError(result.error);
          return;
        }
        setData(result.data);
        const wanted = new URLSearchParams(window.location.search).get("template");
        const first = result.data.templates.find((template) => template.id === wanted) ?? result.data.templates[0];
        if (first) open(first);
        else openNew(toDraft(newLabelTemplateSettings("Обычная 58 × 40"), true));
      } catch (loadFailure) {
        logAppError("Label templates page load error", loadFailure);
        if (!cancelled) setLoadError(getErrorMessage(loadFailure));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const templates = useMemo(() => data?.templates ?? [], [data]);
  const saved = templates.find((template) => template.id === selectedId) ?? null;
  const settings = useMemo(() => (draft ? toSettings(draft) : null), [draft]);
  const preview = settings ? previewSettings(settings, saved ?? newLabelTemplateSettings()) : null;
  const problem = settings ? labelTemplateProblem(settings) : null;
  const isDirty = !!draft && !!baseline && !sameDraft(draft, baseline);
  const canSave = (!saved || isDirty) && !problem && !isSaving;
  const readOnly = !data?.canManage;
  const atLimit = templates.length >= MAX_LABEL_TEMPLATES;

  // Does everything fit? Measured on the drawn label whenever it changes.
  const drawnKey = preview ? `${JSON.stringify(preview)}|${sampleId}` : "";
  useLayoutEffect(() => {
    const element = labelRef.current;
    setOverflows(
      !!element &&
        (element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1),
    );
  }, [drawnKey]);

  function confirmLeave() {
    return !isDirty || window.confirm("Изменения в шаблоне не сохранены. Продолжить без сохранения?");
  }

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setMessage(null);
  }

  /** A new size: font, barcode and padding follow it. */
  function applySize(widthMm: number, heightMm: number) {
    const fit = recommendedForSize(widthMm, heightMm);
    setDraft((current) =>
      current
        ? {
            ...current,
            widthMm: formatMm(widthMm),
            heightMm: formatMm(heightMm),
            paddingMm: formatMm(fit.paddingMm),
            fontPt: formatMm(fit.fontPt),
            pricePt: formatMm(fit.pricePt),
            barcodeHeightMm: formatMm(fit.barcodeHeightMm),
            nameLines: String(fit.nameLines),
            showSku: fit.showSku,
          }
        : current,
    );
    setMessage(null);
  }

  function selectTemplate(template: LabelTemplate) {
    if (template.id === selectedId || !confirmLeave()) return;
    open(template);
    setMessage(null);
  }

  function startNew() {
    if (!confirmLeave()) return;
    openNew(toDraft(newLabelTemplateSettings(freeName("Новая этикетка", templates)), false));
  }

  function copyTemplate() {
    if (!draft) return;
    // The copy takes what is on the screen, unsaved changes included; the original stays as saved.
    openNew({ ...draft, name: freeName(`${draft.name.trim().slice(0, 48)} (копия)`, templates), isDefault: false });
  }

  function cancelNew() {
    const fallback = templates.find((template) => template.isDefault) ?? templates[0];
    if (fallback && confirmLeave()) open(fallback);
  }

  function reset() {
    if (baseline) setDraft(baseline);
    setError(null);
  }

  async function save() {
    if (!draft || !settings || !canSave) return;
    setIsSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await saveLabelTemplate({ ...settings, id: selectedId, isDefault: draft.isDefault });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const template = result.data;
      setData((current) => {
        if (!current) return current;
        const others = current.templates
          .filter((item) => item.id !== template.id)
          .map((item) => (template.isDefault ? { ...item, isDefault: false } : item));
        return { ...current, templates: sortTemplates([...others, template]) };
      });
      open(template);
      setMessage(selectedId ? "Шаблон сохранён." : "Шаблон создан. Его можно выбрать при печати.");
    } catch (saveFailure) {
      logAppError("Label template save error", saveFailure);
      setError(getErrorMessage(saveFailure));
    } finally {
      setIsSaving(false);
    }
  }

  async function remove() {
    if (!saved) return;
    if (!window.confirm(`Удалить шаблон «${saved.name}»?`)) return;
    setIsSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await deleteLabelTemplate(saved.id);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const remaining = templates.filter((template) => template.id !== saved.id);
      setData((current) => (current ? { ...current, templates: remaining } : current));
      if (remaining[0]) open(remaining[0]);
      setMessage(`Шаблон «${saved.name}» удалён.`);
    } catch (deleteFailure) {
      logAppError("Label template delete error", deleteFailure);
      setError(getErrorMessage(deleteFailure));
    } finally {
      setIsSaving(false);
    }
  }

  function numberInput(field: LabelNumberField, unit: string) {
    if (!draft || !settings) return null;
    const limit = LABEL_LIMITS[field];
    const invalid = !numberOk(field, settings[field]);
    return (
      <Field label={limit.label} hint={`от ${formatMm(limit.min)} до ${formatMm(limit.max)} ${unit}`}>
        <div className="relative">
          <Input
            className={cn("pr-10", invalid && "border-red-300 focus-visible:ring-red-300")}
            inputMode="decimal"
            value={draft[field]}
            aria-invalid={invalid}
            onChange={(event) => update(field, event.target.value.replace(/[^\d.,]/g, "").slice(0, 5))}
          />
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
            {unit}
          </span>
        </div>
      </Field>
    );
  }

  const shop: LabelShop = { companyName: data?.companyName ?? "", currency: data?.currency ?? "KGS" };
  const sample = samples(data?.skuPrefix ?? "")[sampleId];

  const warnings: string[] = [];
  let scale = 1;
  let layout: ReturnType<typeof sheetLayout> | null = null;
  if (preview) {
    if (overflows) {
      warnings.push(
        "Не всё помещается — низ этикетки обрежется. Уменьшите шрифт или высоту штрих-кода, уберите лишнюю строку или увеличьте этикетку.",
      );
    }
    const pattern = barcodePattern(sample.item.barcode);
    if (preview.showBarcode && pattern) {
      const barMm = (preview.widthMm - preview.paddingMm * 2) / (pattern.quietLeft + pattern.modules.length + pattern.quietRight);
      if (barMm < MIN_BAR_MM) {
        warnings.push(
          `Штрих-код слишком узкий (полоска ${formatMm(Math.round(barMm * 100) / 100)} мм) — сканер может его не прочитать. Нужна этикетка шире или отступ меньше.`,
        );
      }
    }
    const widthPx = preview.widthMm * PX_PER_MM;
    const heightPx = preview.heightMm * PX_PER_MM;
    const fit = Math.min(3, (stage.width || widthPx) / widthPx, stage.maxHeight / heightPx);
    scale = Math.max(0.3, Math.floor(fit * 10) / 10);
    if (preview.paper === "a4") layout = sheetLayout(preview);
  }

  const actualSize = preview ? (
    <div className="flex flex-wrap items-end gap-6">
      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">В натуральную величину (примерно, зависит от экрана)</p>
        <div className="inline-block ring-1 ring-slate-300">
          <LabelView item={sample.item} template={preview} shop={shop} />
        </div>
      </div>
      {layout ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">
            Лист A4: {layout.columns} × {layout.rows}
          </p>
          <SheetDiagram template={preview} />
        </div>
      ) : null}
    </div>
  ) : null;

  return (
    <>
      <PageHeader
        title="Шаблоны этикеток"
        back={{ href: "/dashboard/products", label: "Товары" }}
        description="Шаблоны под разные товары: размер, что печатать и крупность шрифта. При печати выбираете шаблон."
        action={
          data?.canManage ? (
            <Button onClick={startNew} disabled={atLimit || isSaving}>
              <Plus />
              Новый шаблон
            </Button>
          ) : null
        }
      />

      {loadError ? (
        <Card className="border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{loadError}</CardContent>
        </Card>
      ) : null}

      {isLoading ? (
        <Card>
          <CardContent className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Загрузка шаблонов
          </CardContent>
        </Card>
      ) : null}

      {data && draft && settings && preview ? (
        <div className="space-y-5">
          {/* A phone gets one strip that scrolls sideways: wrapped, every template would take its own row. */}
          <div
            className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:p-0 [&::-webkit-scrollbar]:hidden"
            aria-label="Шаблоны этикеток"
          >
            {templates.map((template) => {
              const selected = template.id === selectedId;
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectTemplate(template)}
                  className={cn(
                    "flex shrink-0 flex-col items-start whitespace-nowrap rounded-lg border bg-white px-3 py-2 text-left shadow-sm transition-colors hover:border-primary/60 sm:min-w-44",
                    selected && "border-primary bg-primary/5 ring-1 ring-primary",
                  )}
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {template.isDefault ? (
                      <Star className="size-3.5 fill-amber-400 text-amber-400" aria-label="Основной" />
                    ) : null}
                    {template.name}
                  </span>
                  <span className="text-xs text-muted-foreground">{labelSizeText(template)}</span>
                </button>
              );
            })}
            {selectedId === null ? (
              <div className="flex shrink-0 flex-col items-start whitespace-nowrap rounded-lg border border-dashed border-primary bg-primary/5 px-3 py-2 sm:min-w-44">
                <span className="text-sm font-medium">{draft.name.trim() || "Новый шаблон"}</span>
                <span className="text-xs text-primary">не сохранён</span>
              </div>
            ) : null}
          </div>

          {/*
            From 1024 px: settings and preview side by side (the settings a little wider until 1400 px, they hold
            two-column rows). Narrower: one column with the preview first — see the preview block below.
          */}
          <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start min-[1400px]:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{saved ? `Шаблон «${saved.name}»` : "Новый шаблон"}</CardTitle>
                <CardDescription>
                  {readOnly
                    ? "У вас нет прав менять шаблоны: их можно только смотреть и выбирать при печати."
                    : "Изменения видны в предпросмотре сразу, сохраняются кнопкой внизу."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <fieldset disabled={readOnly || isSaving} className="space-y-6">
                  <section className="space-y-4">
                    <SectionTitle>Основное</SectionTitle>
                    {/* One column between 1024 and 1400: beside the preview the paper list would be cut. */}
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 min-[1400px]:grid-cols-2">
                      <Field label="Название шаблона">
                        <Input value={draft.name} maxLength={60} onChange={(event) => update("name", event.target.value)} />
                      </Field>
                      <Field label="Бумага">
                        <select
                          className={selectClassName}
                          value={draft.paper}
                          onChange={(event) => update("paper", event.target.value === "a4" ? "a4" : "roll")}
                        >
                          <option value="roll">Рулон — принтер этикеток</option>
                          <option value="a4">Лист A4 — самоклеящиеся этикетки</option>
                        </select>
                      </Field>
                    </div>
                    <label className="flex items-start gap-3">
                      <Switch
                        aria-label="Основной шаблон"
                        checked={draft.isDefault}
                        disabled={saved?.isDefault}
                        onCheckedChange={(value) => update("isDefault", value)}
                      />
                      <span className="text-sm">
                        <span className="font-medium">Основной шаблон</span>
                        <span className="block text-xs text-muted-foreground">
                          {saved?.isDefault
                            ? "Выбран при печати сразу. Чтобы сменить, сделайте основным другой шаблон."
                            : "Будет выбран при печати сразу."}
                        </span>
                      </span>
                    </label>
                  </section>

                  <section className="space-y-4">
                    <SectionTitle>Размер</SectionTitle>
                    <div className="flex flex-wrap gap-2">
                      {LABEL_SIZE_PRESETS.filter((size) => size.paper === draft.paper).map((size) => {
                        const active = settings.widthMm === size.widthMm && settings.heightMm === size.heightMm;
                        return (
                          <button
                            key={`${size.widthMm}x${size.heightMm}`}
                            type="button"
                            onClick={() => applySize(size.widthMm, size.heightMm)}
                            className={cn(
                              "rounded-md border bg-white px-2.5 py-2 text-sm transition-colors hover:border-primary/60 disabled:opacity-50 sm:py-1",
                              active && "border-primary bg-primary/5 font-medium text-primary",
                            )}
                          >
                            {formatMm(size.widthMm)} × {formatMm(size.heightMm)}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Готовый размер сразу подбирает шрифт и высоту штрих-кода. Свой размер — введите ниже.
                    </p>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 sm:gap-4">
                      {numberInput("widthMm", "мм")}
                      {numberInput("heightMm", "мм")}
                      <div className="col-span-2 sm:col-span-1">{numberInput("paddingMm", "мм")}</div>
                    </div>
                    {layout ? (
                      <p className="rounded-lg border bg-slate-50 px-3 py-2 text-sm text-muted-foreground">
                        На листе A4: {layout.columns} × {layout.rows} = {labelCountText(layout.perSheet)}. Размер должен совпадать с
                        вашими листами, иначе печать не попадёт в этикетки.
                      </p>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => applySize(preview.widthMm, preview.heightMm)}
                    >
                      <Wand2 />
                      Подобрать шрифт под размер
                    </Button>
                  </section>

                  <section className="space-y-4">
                    <SectionTitle>Что печатать</SectionTitle>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {ELEMENTS.map((element) => (
                        <div key={element.key} className="space-y-2 rounded-lg border px-3 py-2.5">
                          <label className="flex items-center gap-3 text-sm">
                            <Switch
                              aria-label={element.label}
                              checked={draft[element.key]}
                              onCheckedChange={(value) => update(element.key, value)}
                            />
                            {element.label}
                          </label>
                          {element.key === "showName" && draft.showName ? (
                            <label className="flex items-center gap-2 pl-14 text-xs text-muted-foreground lg:pl-0 2xl:pl-14">
                              Строк, не больше
                              <select
                                className={cn(selectClassName, "h-8 w-16 px-2 pr-6 text-xs")}
                                value={draft.nameLines}
                                onChange={(event) => update("nameLines", event.target.value)}
                              >
                                {[1, 2, 3, 4].map((lines) => (
                                  <option key={lines} value={String(lines)}>
                                    {lines}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                          {element.key === "showBarcode" && draft.showBarcode ? (
                            <label className="flex items-center gap-2 pl-14 text-xs text-muted-foreground lg:pl-0 2xl:pl-14">
                              <input
                                type="checkbox"
                                className="size-4 accent-primary"
                                checked={draft.showBarcodeDigits}
                                onChange={(event) => update("showBarcodeDigits", event.target.checked)}
                              />
                              Цифры под штрих-кодом
                            </label>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="space-y-4">
                    <SectionTitle>Шрифт и штрих-код</SectionTitle>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:gap-4">
                      <div className="col-span-2 sm:col-span-1">
                        <Field label="Выравнивание">
                          <select
                            className={selectClassName}
                            value={draft.align}
                            onChange={(event) => update("align", event.target.value === "center" ? "center" : "left")}
                          >
                            <option value="left">Слева, цена справа</option>
                            <option value="center">По центру</option>
                          </select>
                        </Field>
                      </div>
                      {numberInput("fontPt", "pt")}
                      {numberInput("pricePt", "pt")}
                      <div className="col-span-2 sm:col-span-1">{numberInput("barcodeHeightMm", "мм")}</div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      pt — пункты, как в Word: 6 pt — мелко, 8 pt — обычный текст на этикетке, 12 pt — крупно.
                    </p>
                  </section>

                  {!readOnly ? (
                    <div className="space-y-3 border-t pt-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button className="w-full sm:w-auto" onClick={save} disabled={!canSave}>
                          {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
                          {saved ? "Сохранить" : "Создать шаблон"}
                        </Button>
                        {saved && isDirty ? (
                          <Button variant="ghost" onClick={reset}>
                            <RotateCcw />
                            Отменить изменения
                          </Button>
                        ) : null}
                        {!saved && templates.length > 0 ? (
                          <Button variant="ghost" onClick={cancelNew}>
                            Отмена
                          </Button>
                        ) : null}
                        {saved ? (
                          <div className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto sm:flex-wrap">
                            <Button variant="outline" onClick={copyTemplate} disabled={atLimit}>
                              <Copy />
                              Копия
                            </Button>
                            <Button
                              variant="outline"
                              className="text-red-600 hover:bg-red-50 hover:text-red-700"
                              onClick={remove}
                              disabled={saved.isDefault}
                              title={
                                saved.isDefault
                                  ? "Основной шаблон нельзя удалить: сначала сделайте основным другой"
                                  : undefined
                              }
                            >
                              <Trash2 />
                              Удалить
                            </Button>
                          </div>
                        ) : null}
                      </div>
                      {problem ? <p className="text-sm text-red-600">{problem}</p> : null}
                      {error ? <p className="text-sm text-red-600">{error}</p> : null}
                      {message ? <p className="text-sm text-emerald-700">{message}</p> : null}
                    </div>
                  ) : null}
                </fieldset>
              </CardContent>
            </Card>

            {/*
              The preview. Beside the settings from 1024 px, pinned while they scroll. On narrower windows it goes
              first and stays under the top bar as a low strip, so a changed setting shows at once — only when the
              window is tall enough (600 px) to leave room for the settings; a phone held sideways just scrolls.
            */}
            <div className="top-[var(--shell-top,0px)] z-10 order-first -mx-4 -my-2 bg-slate-50/95 px-4 py-2 backdrop-blur md:-mx-6 md:px-6 lg:sticky lg:top-[calc(var(--shell-top,0px)+1rem)] lg:order-none lg:m-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none [@media(max-width:1023px)_and_(min-height:600px)]:sticky">
              <Card className="lg:max-h-[calc(100dvh_-_var(--shell-top,0px)_-_2rem)] lg:overflow-y-auto">
                <CardHeader className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 space-y-0 px-3 pb-2 pt-2.5 lg:items-start lg:p-5">
                  <div className="space-y-1.5">
                    <CardTitle>Предпросмотр</CardTitle>
                    <CardDescription className="hidden lg:block">
                      {scale === 1 ? "Так этикетка будет напечатана." : `Увеличено ×${formatMm(scale)}. Так этикетка будет напечатана.`}
                    </CardDescription>
                  </div>
                  <div className="inline-flex rounded-md border bg-slate-50 p-0.5" role="group" aria-label="Пример товара">
                    {(Object.keys(samples("")) as SampleId[]).map((id) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={sampleId === id}
                        onClick={() => setSampleId(id)}
                        className={cn(
                          "rounded px-2.5 py-1 text-xs text-muted-foreground transition-colors",
                          sampleId === id && "bg-white font-medium text-foreground shadow-sm",
                        )}
                      >
                        <span className="sm:hidden">{samples("")[id].shortLabel}</span>
                        <span className="hidden sm:inline">{samples("")[id].label}</span>
                      </button>
                    ))}
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 p-3 pt-0 lg:space-y-4 lg:p-5 lg:pt-0">
                  <div
                    ref={observeStage}
                    className="flex justify-center overflow-hidden rounded-lg bg-slate-100 p-3 [--label-max-h:152] sm:[--label-max-h:200] lg:p-6 lg:[--label-max-h:320]"
                  >
                    <div
                      className="shadow-md ring-1 ring-slate-300"
                      style={{ width: preview.widthMm * PX_PER_MM * scale, height: preview.heightMm * PX_PER_MM * scale }}
                    >
                      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>
                        <LabelView ref={labelRef} item={sample.item} template={preview} shop={shop} />
                      </div>
                    </div>
                  </div>

                  {warnings.length > 0 ? (
                    warnings.map((warning) => (
                      <p
                        key={warning}
                        className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 lg:text-sm"
                      >
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                        {warning}
                      </p>
                    ))
                  ) : (
                    <p className="flex items-center gap-2 text-xs text-emerald-700 lg:text-sm">
                      <CheckCircle2 className="size-4" />
                      Всё помещается.
                    </p>
                  )}

                  <div className="hidden lg:block">{actualSize}</div>
                </CardContent>
              </Card>
            </div>

            {/* Narrow windows: the real-size label and the sheet go under the settings, to keep the pinned strip low. */}
            <Card className="lg:hidden">
              <CardContent className="p-4">{actualSize}</CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </>
  );
}
