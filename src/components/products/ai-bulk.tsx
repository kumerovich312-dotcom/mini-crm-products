"use client";

import { useState } from "react";
import { AlertTriangle, Check, Info, Loader2, Sparkles, X } from "lucide-react";

import { plural } from "@/components/products/product-card-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { AI_TONES, type AiTone } from "@/modules/catalog/ai-description";
import { AI_BULK_PARTS, MAX_AI_BULK_PRODUCTS, type AiBulkPart, type AiRunView, type AiStartResult } from "@/modules/catalog/ai-bulk";
import { startAiDescriptions } from "@/modules/catalog/ai-bulk.actions";
import type { BulkSelection } from "@/modules/catalog/bulk";

// «Описания с ИИ» in the products list: the window that starts a run for the chosen products,
// the panel with its progress and the marks of the rows.

const PRODUCTS: [string, string, string] = ["товар", "товара", "товаров"];
const number = (value: number) => value.toLocaleString("ru-RU");
const countText = (count: number) => `${number(count)} ${plural(count, PRODUCTS)}`;

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border-2",
        checked ? "border-violet-600 bg-violet-600 text-white" : "border-slate-300 bg-white",
      )}
    >
      {checked ? <Check className="size-3" strokeWidth={3} /> : null}
    </span>
  );
}

const PART_NOTES: Record<AiBulkPart, string> = {
  short: "1–2 предложения для списка и бота",
  description: "о товаре, особенности, характеристики",
  keywords: "как ещё ищут: добавятся к своим",
};

/** "около 3 минут" for the time left. */
export function minutesText(seconds: number) {
  if (seconds < 60) return "меньше минуты";
  const minutes = Math.round(seconds / 60);
  return `около ${minutes} ${plural(minutes, ["минуты", "минут", "минут"])}`;
}

export function AiBulkDialog({
  open,
  onOpenChange,
  count,
  who,
  selection,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  /** "Кроссовки, Кеды и ещё 22". */
  who: string;
  selection: BulkSelection;
  onStarted: (result: AiStartResult) => void;
}) {
  const [parts, setParts] = useState<Set<AiBulkPart>>(new Set(["short", "description", "keywords"]));
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [tone, setTone] = useState<AiTone>("warm");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tooMany = count > MAX_AI_BULK_PRODUCTS;

  function togglePart(part: AiBulkPart) {
    setParts((current) => {
      const next = new Set(current);
      if (next.has(part)) next.delete(part);
      else next.add(part);
      return next;
    });
  }

  async function start() {
    setBusy(true);
    setError(null);
    const result = await startAiDescriptions(selection, { parts: [...parts], onlyEmpty, tone });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onStarted(result.data);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
              <Sparkles className="size-4" />
            </span>
            Описания с ИИ: {countText(count)}
          </DialogTitle>
          <DialogDescription>{who}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-5">
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Что заполняем</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              {AI_BULK_PARTS.map((part) => {
                const on = parts.has(part.key);
                return (
                  <button
                    key={part.key}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => togglePart(part.key)}
                    className={cn(
                      "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm",
                      on ? "border-violet-300 bg-violet-50/50" : "hover:bg-slate-50",
                    )}
                  >
                    <CheckBox checked={on} />
                    <span>
                      {part.label}
                      <span className="block text-xs text-muted-foreground">{PART_NOTES[part.key]}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              role="checkbox"
              aria-checked={onlyEmpty}
              onClick={() => setOnlyEmpty((current) => !current)}
              className="flex items-start gap-2.5 rounded-lg px-1 py-1 text-left text-sm hover:bg-slate-50"
            >
              <CheckBox checked={onlyEmpty} />
              <span>
                Только пустые поля
                <span className="block text-xs text-muted-foreground">
                  {onlyEmpty
                    ? "что уже написано — не трогаем; товары, где всё заполнено, пропустим"
                    : "краткое и полное описание перепишем заново, старые тексты останутся в истории товара"}
                </span>
              </span>
            </button>
          </section>

          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Как писать</h3>
            <div role="radiogroup" aria-label="Как писать" className="flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-1 sm:inline-flex">
              {AI_TONES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="radio"
                  aria-checked={tone === item.key}
                  onClick={() => setTone(item.key)}
                  className={cn(
                    "flex-auto whitespace-nowrap rounded-md px-2 py-1.5 text-sm text-slate-600 sm:flex-none sm:px-3",
                    tone === item.key && "bg-white font-semibold text-violet-700 shadow-sm",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>

          <p className="flex gap-2 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-sm text-violet-950">
            <Info className="mt-0.5 size-4 shrink-0 text-violet-600" />
            <span>
              Пишем по очереди на сервере, около 10 секунд на товар — страницу можно закрыть. Тексты сохраняются сразу, но
              с меткой <b>«✦ ИИ · проверить»</b>: по ней фильтр в списке. Чего ИИ не знает (материал, размеры, страна) —
              не пишет. Товары без фото и характеристик пропустим: ИИ пришлось бы выдумывать.
            </span>
          </p>
          {tooMany ? (
            <p className="text-sm text-red-600">
              За раз — не больше {MAX_AI_BULK_PRODUCTS} товаров. Выберите часть списка, например одну категорию.
            </p>
          ) : null}
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button
            className="bg-violet-600 text-white hover:bg-violet-700"
            disabled={busy || parts.size === 0 || tooMany}
            onClick={() => void start()}
          >
            {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
            Начать
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function skippedText(items: AiRunView["skipped"]) {
  return items.map((item, index) => `${index === 0 ? countText(item.count) : number(item.count)} — ${item.reason}`).join(" · ");
}

/** The run's progress over the list: «9 из 24 готово», «Остановить»; when over — what came of it. */
export function AiRunPanel({
  run,
  stopping,
  onStop,
  onShowWritten,
  onClose,
}: {
  run: AiRunView;
  stopping: boolean;
  onStop: () => void;
  /** «Показать написанные»: the list filtered by the «ИИ · проверить» mark. */
  onShowWritten: () => void;
  onClose: () => void;
}) {
  const running = run.status === "running";
  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const tone = AI_TONES.find((item) => item.key === run.tone);
  const chips = [
    run.onlyEmpty ? "только пустые поля" : "переписать заново",
    ...run.parts.map((part) => AI_BULK_PARTS.find((item) => item.key === part)?.short ?? part),
    `тон: ${tone?.label.toLowerCase() ?? run.tone}`,
  ];
  const title = running
    ? `Описания с ИИ: ${countText(run.total)}`
    : run.status === "finished"
      ? `Описания с ИИ готовы: написано ${number(run.written)} из ${number(run.total)}`
      : `Описания с ИИ остановлены: написано ${number(run.written)} из ${number(run.total)}`;

  return (
    <section
      aria-label="Описания с ИИ"
      className="mb-4 grid gap-5 rounded-xl border bg-white p-5 shadow-sm lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
    >
      <div className="min-w-0">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
            <Sparkles className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold">{title}</h2>
            <p className="text-sm text-muted-foreground">
              {running
                ? "Пишем по очереди на сервере — страницу можно закрыть."
                : `Запустил(а) ${run.startedByName}.${run.written > 0 ? " Тексты сохранены с меткой «✦ ИИ · проверить»." : ""}`}
            </p>
          </div>
          {!running ? (
            <button
              type="button"
              aria-label="Закрыть"
              className="rounded p-1 text-muted-foreground hover:bg-slate-100 hover:text-foreground"
              onClick={onClose}
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-violet-400 transition-all" style={{ width: `${percent}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span>
            <b>
              {number(run.done)} из {number(run.total)}
            </b>{" "}
            готово
            {run.failed > 0 ? <span className="text-red-700"> · не получилось {number(run.failed)}</span> : null}
            {run.cancelled > 0 ? <span className="text-muted-foreground"> · не начаты {number(run.cancelled)}</span> : null}
          </span>
          {running && run.secondsLeft !== null ? (
            <span className="text-muted-foreground">осталось {minutesText(run.secondsLeft)}</span>
          ) : null}
        </div>
        {run.stopReason ? (
          <p className="mt-3 flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
            {run.stopReason}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          {running && run.canManage ? (
            <Button size="sm" variant="outline" disabled={stopping} onClick={onStop}>
              {stopping ? <Loader2 className="animate-spin" /> : null}
              Остановить
            </Button>
          ) : null}
          {run.written > 0 ? (
            <Button size="sm" variant="outline" className="border-violet-200 text-violet-700 hover:bg-violet-50" onClick={onShowWritten}>
              <Sparkles />
              Показать с меткой «ИИ · проверить»
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-w-0 space-y-4 text-sm">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Что заполняем</h3>
          <div className="flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <span key={chip} className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
                {chip}
              </span>
            ))}
          </div>
        </div>
        {run.skipped.length > 0 ? (
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Пропущено</h3>
            <p className="text-slate-700">{skippedText(run.skipped)}</p>
            <p className="text-xs text-muted-foreground">
              Например: {run.skipped.flatMap((item) => item.examples).slice(0, 3).join(", ")}
            </p>
          </div>
        ) : null}
        <p className="flex gap-2 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-violet-950">
          <Info className="mt-0.5 size-4 shrink-0 text-violet-600" />
          <span>
            Сохраняем сразу, но с меткой «✦ ИИ · проверить» — по ней фильтр в списке. Если ИИ чего-то не знает, эту строку
            описания пропускает.
          </span>
        </p>
      </div>
    </section>
  );
}

/** The row's mark in the list: waiting, being written, or written and not checked yet. */
export function AiTextMark({ state }: { state: "queued" | "writing" | "unchecked" }) {
  if (state === "queued") return <span className="text-xs text-muted-foreground">ИИ: в очереди</span>;
  if (state === "writing") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-violet-700">
        <Loader2 className="size-3 animate-spin" />
        ИИ пишет…
      </span>
    );
  }
  return (
    <span
      className="inline-flex whitespace-nowrap rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700"
      title="Тексты написал ИИ: проверьте их в карточке"
    >
      ✦ ИИ · проверить
    </span>
  );
}
