"use client";

import { useRef, useState } from "react";
import { Bold, Globe, Heading2, Heading3, ImageIcon, Italic, Link2, List, ListOrdered, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatAmount, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { renderRichText } from "@/modules/catalog/rich-text";
import type { ProductHistoryEntry } from "@/modules/catalog/product-card.actions";
import type { ProductStatus } from "@/types/database";

// Pieces of the product card (variant "passport + tabs"): the status switch, the completeness ring,
// the description editor, the previews and the history list. State lives in product-card-form.tsx.

export type CardTab = "main" | "variants" | "stock" | "description" | "media" | "seo" | "preview" | "history";

export function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-foreground" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

/** "3 варианта", "5 вариантов". */
export function plural(count: number, forms: [string, string, string]) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/** "−19%" when the old price is above the price, otherwise null. */
export function discountLabel(price: number | null, oldPrice: number | null) {
  if (price === null || oldPrice === null || oldPrice <= price || oldPrice <= 0) return null;
  return `−${Math.round((1 - price / oldPrice) * 100)}%`;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const STATUS_OPTIONS: Array<{ value: ProductStatus; label: string; title: string }> = [
  { value: "active", label: "Активен", title: "Товар в продаже: виден в каталоге, на сайте и боту" },
  { value: "draft", label: "Черновик", title: "Товар ещё готовится: бот и сайт его не видят" },
  { value: "hidden", label: "Скрыт", title: "Товар снят с продажи: бот и сайт его не видят" },
];

export function StatusSegment({
  value,
  disabled,
  onChange,
}: {
  value: ProductStatus;
  disabled?: boolean;
  onChange: (status: ProductStatus) => void;
}) {
  // "Нет в наличии" is shown only for products that already have it.
  const options =
    value === "out_of_stock"
      ? [...STATUS_OPTIONS, { value: "out_of_stock" as const, label: "Нет в наличии", title: "Товар закончился" }]
      : STATUS_OPTIONS;

  return (
    <div role="radiogroup" aria-label="Статус товара" className="inline-flex rounded-lg border bg-white p-0.5 shadow-sm">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          title={option.title}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-md px-1.5 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60 sm:px-2.5 sm:py-1 sm:text-sm",
            value === option.value &&
              (option.value === "active"
                ? "bg-emerald-50 text-emerald-700 hover:text-emerald-700"
                : option.value === "out_of_stock"
                  ? "bg-amber-50 text-amber-700 hover:text-amber-700"
                  : "bg-slate-100 text-slate-800 hover:text-slate-800"),
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Completeness
// ---------------------------------------------------------------------------

export type CompletenessItem = {
  key: string;
  done: boolean;
  /** What is missing: "Нет полного описания". */
  todo: string;
  /** Button text: "Описание". */
  action: string;
  tab: CardTab;
  /** Set when AI can write it: the button becomes "✦ С ИИ". */
  ai?: () => void;
};

export function CompletenessRing({ percent }: { percent: number }) {
  const radius = 20;
  const length = 2 * Math.PI * radius;
  const color = percent >= 100 ? "#059669" : percent >= 60 ? "#2563eb" : "#d97706";
  return (
    <svg viewBox="0 0 48 48" className="size-12 shrink-0" aria-hidden>
      <circle cx="24" cy="24" r={radius} fill="none" stroke="#e2e8f0" strokeWidth="5" />
      {percent > 0 ? (
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${(length * percent) / 100} ${length}`}
          transform="rotate(-90 24 24)"
        />
      ) : null}
      <text x="24" y="28" textAnchor="middle" fontSize="11" fontWeight="600" fill="#0f172a">
        {percent}%
      </text>
    </svg>
  );
}

export function CompletenessCard({ items, onGo }: { items: CompletenessItem[]; onGo: (tab: CardTab) => void }) {
  const done = items.filter((item) => item.done).length;
  const percent = items.length === 0 ? 100 : Math.round((done / items.length) * 100);
  const left = items.filter((item) => !item.done);

  return (
    <section className="rounded-lg border bg-white p-4 shadow-soft">
      <div className="flex items-center gap-3">
        <CompletenessRing percent={percent} />
        <div className="min-w-0">
          <p className="text-sm font-semibold">Карточка заполнена на {percent}%</p>
          <p className="text-xs text-muted-foreground">
            {left.length === 0
              ? "Всё готово для сайта и бота"
              : `Осталось ${left.length} ${plural(left.length, ["шаг", "шага", "шагов"])}`}
          </p>
        </div>
      </div>
      {left.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {left.map((item) => (
            <li key={item.key} className="flex items-center gap-2 text-sm">
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-amber-100 text-[10px] font-bold text-amber-700">
                !
              </span>
              <span className="min-w-0 flex-1 truncate" title={item.todo}>
                {item.todo}
              </span>
              {item.ai ? (
                <button
                  type="button"
                  className="shrink-0 text-xs font-semibold text-violet-700 hover:underline"
                  title="Написать черновик с ИИ"
                  onClick={item.ai}
                >
                  ✦ С ИИ
                </button>
              ) : (
                <button
                  type="button"
                  className="shrink-0 text-xs font-medium text-primary hover:underline"
                  onClick={() => onGo(item.tab)}
                >
                  {item.action}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** A checkbox with a short note, for "На сайте" / "Для бота". */
export function CheckFlag({
  label,
  note,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2 rounded-md border bg-white px-3 py-2 text-sm",
        disabled && "cursor-not-allowed bg-slate-50 text-muted-foreground",
      )}
    >
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Full description: toolbar, edit / preview
// ---------------------------------------------------------------------------

/** Styles of the rendered description (renderRichText) in the card and the previews. */
export const RICH_TEXT_CLASS =
  "text-sm leading-relaxed text-foreground [&_a]:text-primary [&_a]:underline [&_h3]:mb-1 [&_h3]:mt-4 [&_h3]:text-base [&_h3]:font-semibold first:[&_h3]:mt-0 [&_h4]:mb-1 [&_h4]:mt-3 [&_h4]:font-semibold [&_li]:mt-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5";

const LINE_MARK = /^(#{2,3}\s+|[-*•]\s+|\d{1,3}[.)]\s+)/;

export function RichTextEditor({
  id,
  value,
  maxLength,
  onChange,
}: {
  id: string;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");

  function select(start: number, end: number) {
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(start, end);
    });
  }

  /** **bold**, *italic*, [link](https://…) around the selection (or a placeholder). */
  function wrap(before: string, after: string, placeholder: string) {
    const element = textareaRef.current;
    if (!element) return;
    const { selectionStart: start, selectionEnd: end } = element;
    const selected = value.slice(start, end) || placeholder;
    onChange(value.slice(0, start) + before + selected + after + value.slice(end));
    select(start + before.length, start + before.length + selected.length);
  }

  /** "## ", "- ", "1. " at the start of every selected line; the same mark again removes it. */
  function markLines(mark: (index: number) => string) {
    const element = textareaRef.current;
    if (!element) return;
    const start = value.lastIndexOf("\n", element.selectionStart - 1) + 1;
    const nextBreak = value.indexOf("\n", element.selectionEnd);
    const end = nextBreak === -1 ? value.length : nextBreak;
    const lines = value.slice(start, end).split("\n");
    const allMarked = lines.every((line, index) => line.startsWith(mark(index)));
    const block = lines
      .map((line, index) => (allMarked ? line.slice(mark(index).length) : mark(index) + line.replace(LINE_MARK, "")))
      .join("\n");
    onChange(value.slice(0, start) + block + value.slice(end));
    select(start, start + block.length);
  }

  const tools: Array<{ label: string; icon: typeof Bold; run: () => void }> = [
    { label: "Заголовок", icon: Heading2, run: () => markLines(() => "## ") },
    { label: "Подзаголовок", icon: Heading3, run: () => markLines(() => "### ") },
    { label: "Жирный", icon: Bold, run: () => wrap("**", "**", "жирный текст") },
    { label: "Курсив", icon: Italic, run: () => wrap("*", "*", "курсив") },
    { label: "Список", icon: List, run: () => markLines(() => "- ") },
    { label: "Нумерованный список", icon: ListOrdered, run: () => markLines((index) => `${index + 1}. `) },
    { label: "Ссылка", icon: Link2, run: () => wrap("[", "](https://)", "текст ссылки") },
  ];

  const html = mode === "preview" ? renderRichText(value) : "";

  return (
    <div className="overflow-hidden rounded-lg border bg-white">
      <div className="flex flex-wrap items-center gap-1 border-b bg-slate-50 px-2 py-1.5">
        {tools.map((tool) => (
          <Button
            key={tool.label}
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            title={tool.label}
            aria-label={tool.label}
            disabled={mode === "preview"}
            onClick={tool.run}
          >
            <tool.icon className="size-4" />
          </Button>
        ))}
        <span className="flex-1" />
        <div className="inline-flex rounded-md border bg-white p-0.5 text-xs">
          {(["edit", "preview"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item}
              onClick={() => setMode(item)}
              className={cn(
                "rounded px-2 py-1 font-medium text-muted-foreground",
                mode === item && "bg-primary text-primary-foreground",
              )}
            >
              {item === "edit" ? "Правка" : "Просмотр"}
            </button>
          ))}
        </div>
      </div>
      {mode === "edit" ? (
        <Textarea
          ref={textareaRef}
          id={id}
          value={value}
          rows={14}
          className="min-h-72 resize-y rounded-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0"
          placeholder={"## О товаре\nЧем хорош, из чего сделан, кому подойдёт.\n\n## Характеристики\n- Материал: …\n- Размеры: …"}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <div className="min-h-72 px-4 py-3">
          {html ? (
            <div className={RICH_TEXT_CLASS} dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <p className="text-sm text-muted-foreground">Описание пустое.</p>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t bg-slate-50 px-3 py-1.5 text-xs text-muted-foreground">
        <span>## заголовок · **жирный** · *курсив* · - список · [текст](https://…)</span>
        <span className={cn(value.length > maxLength && "font-medium text-red-600")}>
          {formatAmount(value.length)} / {formatAmount(maxLength)}
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Site and search engines
// ---------------------------------------------------------------------------

export function SeoSnippet({ title, slug, description }: { title: string; slug: string; description: string }) {
  return (
    <div className="rounded-lg border bg-white p-4">
      <p className="text-xs text-muted-foreground">Так страница может выглядеть в поиске Google и Яндекса</p>
      <div className="mt-3 max-w-xl">
        <p className="truncate text-xs text-slate-600">сайт магазина › {slug || "адрес-страницы"}</p>
        <p className="mt-0.5 truncate text-lg leading-snug text-[#1a0dab]">{title || "Название товара"}</p>
        <p className="mt-1 line-clamp-2 text-sm text-slate-600">
          {description || "Описание появится из краткого описания товара."}
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// What the client sees
// ---------------------------------------------------------------------------

export type ClientPreviewData = {
  name: string;
  price: number | null;
  oldPrice: number | null;
  currency: string;
  shortDescription: string;
  descriptionHtml: string;
  photoUrl: string | null;
  photoCount: number;
  /** "В наличии: 14 шт" / "Нет в наличии". */
  stockLine: string;
  /** "Размер: S, M, L"; empty without variants. */
  variantLines: string[];
  forBot: boolean;
  onSite: boolean;
  /** Why the bot or the site does not show the product; empty when both do. */
  warnings: string[];
};

function PriceLine({ price, oldPrice, currency }: { price: number | null; oldPrice: number | null; currency: string }) {
  if (price === null) return <span className="text-muted-foreground">Цена не указана</span>;
  const discount = discountLabel(price, oldPrice);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <b>{formatMoney(price, currency)}</b>
      {discount && oldPrice !== null ? (
        <>
          <s className="text-xs text-muted-foreground">{formatAmount(oldPrice)}</s>
          <span className="rounded bg-red-50 px-1 text-xs font-medium text-red-600">{discount}</span>
        </>
      ) : null}
    </span>
  );
}

export function ClientPreview({ data }: { data: ClientPreviewData }) {
  return (
    <div className="space-y-4">
      {data.warnings.length > 0 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {data.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {/* Side by side only where each preview gets about 400 px: the one-column card from 1024, the two-column from 1440. */}
      <div className="grid gap-4 lg:max-[1359px]:grid-cols-2 min-[1440px]:grid-cols-2">
        <section className="rounded-lg border bg-[#efeae2] p-4">
          <p className="mb-3 flex items-center gap-2 text-xs font-medium text-slate-600">
            <MessageCircle className="size-4" />
            Ответ бота в WhatsApp, Instagram или Telegram — примерно так
          </p>
          <div className="max-w-xs rounded-lg rounded-tl-none bg-white p-1.5 text-sm shadow-sm">
            {/* Without a photo the bot answers with text only. */}
            {data.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt="" src={data.photoUrl} className="aspect-square w-full rounded-md object-cover" />
            ) : null}
            <div className={cn("space-y-1 px-1.5 pb-1", data.photoUrl ? "pt-2" : "pt-1")}>
              <p className="font-semibold">{data.name || "Название товара"}</p>
              <p>
                <PriceLine price={data.price} oldPrice={data.oldPrice} currency={data.currency} />
              </p>
              <p className="text-xs text-slate-600">{data.stockLine}</p>
              {data.variantLines.map((line) => (
                <p key={line} className="text-xs text-slate-600">
                  {line}
                </p>
              ))}
              {data.shortDescription ? <p className="pt-1">{data.shortDescription}</p> : null}
              {data.photoCount > 1 ? (
                <p className="pt-1 text-xs text-muted-foreground">Ещё фото: {data.photoCount - 1} — бот пришлёт по просьбе</p>
              ) : null}
            </div>
          </div>
        </section>

        <section className="rounded-lg border bg-white p-4">
          <p className="mb-3 flex items-center gap-2 text-xs font-medium text-slate-600">
            <Globe className="size-4" />
            Страница товара на сайте
          </p>
          <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
            {data.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt="" src={data.photoUrl} className="aspect-square w-full rounded-md border object-cover" />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center rounded-md bg-slate-100 text-slate-400">
                <ImageIcon className="size-8" />
              </div>
            )}
            <div className="min-w-0 space-y-2">
              <p className="text-base font-semibold">{data.name || "Название товара"}</p>
              <p className="text-lg">
                <PriceLine price={data.price} oldPrice={data.oldPrice} currency={data.currency} />
              </p>
              <p className="text-xs text-slate-600">{data.stockLine}</p>
              {data.shortDescription ? <p className="text-sm text-slate-700">{data.shortDescription}</p> : null}
            </div>
          </div>
          {data.descriptionHtml ? (
            <div
              className={cn(RICH_TEXT_CLASS, "mt-4 max-h-80 overflow-y-auto border-t pt-3")}
              dangerouslySetInnerHTML={{ __html: data.descriptionHtml }}
            />
          ) : (
            <p className="mt-4 border-t pt-3 text-sm text-muted-foreground">Полного описания пока нет.</p>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

const historyDate = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });

export function HistoryList({
  entries,
  loading,
  error,
}: {
  entries: ProductHistoryEntry[];
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="text-sm text-muted-foreground">Загрузка истории…</p>;
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Изменений пока нет.</p>;
  return (
    <ol className="space-y-3">
      {entries.map((entry) => (
        <li key={entry.id} className="grid gap-1 border-l-2 border-slate-200 pl-3 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-3">
          <time className="text-xs text-muted-foreground" dateTime={entry.createdAt}>
            {historyDate.format(new Date(entry.createdAt))}
          </time>
          <div className="min-w-0 text-sm">
            <p className="break-words">{entry.summary}</p>
            <p className="text-xs text-muted-foreground">{entry.actorName}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
