"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  Coins,
  Download,
  Eye,
  EyeOff,
  Folder,
  Info,
  Loader2,
  MoreHorizontal,
  PencilLine,
  Printer,
  Sparkles,
  Tags,
  Trash2,
  X,
} from "lucide-react";

import { CategoryPicker } from "@/components/catalog/category-picker";
import { AiBulkDialog } from "@/components/products/ai-bulk";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import {
  BULK_STATUS_LABELS,
  MAX_BULK_KEYWORDS,
  PRICE_ROUNDING_LABELS,
  applyPriceChange,
  priceChangeLabel,
  type BulkResult,
  type BulkSelection,
  type BulkStatus,
  type PriceChange,
  type PriceChangeMode,
  type PriceRounding,
} from "@/modules/catalog/bulk";
import type { AiStartResult } from "@/modules/catalog/ai-bulk";
import {
  bulkAddKeywords,
  bulkChangePrice,
  bulkDeleteProducts,
  bulkSetBotVisibility,
  bulkSetCategory,
  bulkSetStatus,
} from "@/modules/catalog/bulk.actions";
import { categoryPathLabel, fieldAppliesToCategory, flattenCategoryTree } from "@/modules/catalog/category-tree";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";
import type { ProductsListPermissions } from "@/modules/catalog/products.actions";
import type { ActionResult } from "@/server/action";
import type { Category, CustomField, Product } from "@/types/database";

// The bar under the products list when rows are ticked, and the windows of its actions:
// labels, category, status, the bot, price, keywords, export, delete.

export type BulkMessage = { tone: "success" | "error"; text: string; skipped: BulkResult["skipped"] };

type Dialog = "category" | "price" | "keywords" | "delete" | "ai" | null;

const PRODUCTS: [string, string, string] = ["товар", "товара", "товаров"];
const number = (value: number) => value.toLocaleString("ru-RU");
const money = (value: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
const countText = (count: number) => `${number(count)} ${plural(count, PRODUCTS)}`;

const PRICE_MODES: Array<{ key: PriceChangeMode; label: string; placeholder: string; hint: string }> = [
  { key: "percent", label: "На процент", placeholder: "10 или −10", hint: "%" },
  { key: "amount", label: "На сумму", placeholder: "200 или −200", hint: "сом" },
  { key: "set", label: "Новая цена", placeholder: "1 500", hint: "сом" },
];

/** "10", "−10", "1 500,5" → a number; null when it isn't one. */
function parseNumber(text: string) {
  const normalized = text.replace(/[\s ]/g, "").replace("−", "-").replace(",", ".");
  if (!normalized || normalized === "-" || normalized === "+") return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** "чайник, электрочайник; kettle" → ["чайник", "электрочайник", "kettle"]. */
function parseWords(text: string) {
  const words: string[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const word = part.replace(/\s+/g, " ").trim();
    if (word && !words.some((item) => item.toLowerCase() === word.toLowerCase())) words.push(word);
  }
  return words;
}

export function BulkActionsBar({
  count,
  total,
  allMatching,
  selection,
  samples,
  categories,
  customFields,
  permissions,
  isExporting,
  onSelectAll,
  onClear,
  onPrintLabels,
  onExport,
  onCategoryCreated,
  onAiStarted,
  onDone,
}: {
  /** Products chosen. */
  count: number;
  /** Products in the list as filtered: "Выбрать все". */
  total: number;
  /** Every product of the list is chosen, not only the ticked rows. */
  allMatching: boolean;
  selection: BulkSelection;
  /** Chosen products of the page on screen: their names and prices are shown in the windows. */
  samples: Product[];
  categories: Category[];
  customFields: CustomField[];
  permissions: ProductsListPermissions;
  isExporting: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onPrintLabels: () => void;
  onExport: () => void;
  onCategoryCreated: (category: Category) => void;
  /** «Описания с ИИ» were queued (or every product was left out). */
  onAiStarted: (result: AiStartResult) => void;
  /** An action finished (or failed outside a window): the page shows the message and reloads. */
  onDone: (message: BulkMessage) => void;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [targetCategory, setTargetCategory] = useState("");
  const [priceMode, setPriceMode] = useState<PriceChangeMode>("percent");
  const [priceText, setPriceText] = useState("");
  const [rounding, setRounding] = useState<PriceRounding>("1");
  const [keywordsText, setKeywordsText] = useState("");
  const [confirmText, setConfirmText] = useState("");

  const tooManyLabels = count > MAX_LABEL_PRODUCTS;
  const who =
    samples.length > 0
      ? samples
          .slice(0, 3)
          .map((product) => product.name)
          .join(", ") + (count > Math.min(samples.length, 3) ? ` и ещё ${number(count - Math.min(samples.length, 3))}` : "")
      : countText(count);

  function open(next: Exclude<Dialog, null>) {
    setError(null);
    setConfirmText("");
    setDialog(next);
  }

  function close() {
    if (!busy) setDialog(null);
  }

  async function run(action: () => Promise<ActionResult<BulkResult>>, describe: (changed: number) => string) {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      if (dialog) setError(result.error);
      else onDone({ tone: "error", text: result.error, skipped: [] });
      return;
    }
    setDialog(null);
    const { changed, skipped } = result.data;
    onDone({ tone: "success", text: changed > 0 ? describe(changed) : "Ничего не изменилось.", skipped });
  }

  // Category window: what the chosen category's products will have.
  const tree = flattenCategoryTree(categories);
  const targetRow = tree.find((row) => row.id === targetCategory);
  const targetFields = targetRow
    ? customFields.filter((field) => fieldAppliesToCategory(field, targetRow.id, categories)).map((field) => field.name)
    : [];

  // Price window: the rule and how it looks on the chosen products of this page.
  const priceValue = parseNumber(priceText);
  const priceChange: PriceChange | null = priceValue === null ? null : { mode: priceMode, value: priceValue, rounding };
  const priceInvalid =
    priceChange === null ||
    (priceMode === "percent" && (priceValue === 0 || priceValue! < -99 || priceValue! > 1000)) ||
    (priceMode === "amount" && priceValue === 0) ||
    (priceMode === "set" && priceValue! < 0);

  const keywords = parseWords(keywordsText);
  const confirmMatches = parseNumber(confirmText) === count;

  return (
    <>
      <div className="pointer-events-none sticky bottom-4 z-30 mt-4 flex justify-center">
        <div
          role="toolbar"
          aria-label="Действия с выбранными товарами"
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-white px-3 py-2 shadow-[0_12px_40px_rgba(15,23,42,0.18)]"
        >
          <span className="px-1 text-sm font-semibold" aria-live="polite">
            Выбрано {number(count)}
          </span>
          {allMatching ? (
            <span className="text-xs text-muted-foreground">все по фильтру</span>
          ) : total > count ? (
            <button type="button" className="text-sm text-primary hover:underline" onClick={onSelectAll}>
              Выбрать все {number(total)}
              <span className="hidden sm:inline"> по фильтру</span>
            </button>
          ) : null}
          <span className="mx-0.5 hidden h-6 w-px bg-slate-200 sm:block" />
          {/* On a phone the actions are one row under the count that scrolls sideways; wider, they wrap with the bar. */}
          <div className="order-last -mx-1 flex w-[calc(100%+0.5rem)] gap-2 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] sm:order-none sm:contents [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || tooManyLabels}
              title={tooManyLabels ? `Этикетки — не больше ${MAX_LABEL_PRODUCTS} товаров за раз` : "Этикетки выбранных товаров"}
              onClick={onPrintLabels}
            >
              <Printer />
              Этикетки
            </Button>
            {permissions.edit ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => open("category")}>
                <Folder />
                Категория
              </Button>
            ) : null}
            {permissions.edit ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={busy}>
                    <Eye />
                    Статус
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="center" side="top">
                  {(["active", "draft", "hidden"] as BulkStatus[]).map((status) => (
                    <DropdownMenuItem
                      key={status}
                      onSelect={() =>
                        void run(
                          () => bulkSetStatus(selection, status),
                          (changed) => `Статус «${BULK_STATUS_LABELS[status]}»: ${countText(changed)}.`,
                        )
                      }
                    >
                      {status === "active" ? <Eye /> : status === "draft" ? <PencilLine /> : <EyeOff />}
                      {status === "active" ? "Сделать активными" : status === "draft" ? "В черновики" : "Скрыть"}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {permissions.edit ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={busy}>
                    <Bot />
                    Для бота
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="center" side="top">
                  <DropdownMenuItem
                    onSelect={() =>
                      void run(() => bulkSetBotVisibility(selection, true), (changed) => `Бот видит: ${countText(changed)}.`)
                    }
                  >
                    <Eye />
                    Показывать боту
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void run(
                        () => bulkSetBotVisibility(selection, false),
                        (changed) => `Скрыто от бота: ${countText(changed)}.`,
                      )
                    }
                  >
                    <EyeOff />
                    Не показывать боту
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {permissions.aiBulk ? (
              <Button
                size="sm"
                variant="outline"
                className="border-violet-200 text-violet-700 hover:bg-violet-50 hover:text-violet-800"
                disabled={busy}
                onClick={() => open("ai")}
              >
                <Sparkles />
                Описания с ИИ
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={busy}>
                  {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
                  Ещё
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="min-w-56">
                {permissions.bulkPrice ? (
                  <DropdownMenuItem onSelect={() => open("price")}>
                    <Coins />
                    Изменить цену…
                    <span className="ml-auto pl-4 text-xs text-muted-foreground">+10%, −200 сом</span>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem disabled={isExporting} onSelect={onExport}>
                  <Download />
                  Выгрузить в Excel
                </DropdownMenuItem>
                {permissions.edit ? (
                  <DropdownMenuItem onSelect={() => open("keywords")}>
                    <Tags />
                    Добавить ключевые слова…
                  </DropdownMenuItem>
                ) : null}
                {permissions.delete ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem destructive onSelect={() => open("delete")}>
                      <Trash2 />
                      Удалить…
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <span className="mx-0.5 hidden h-6 w-px bg-slate-200 sm:block" />
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto size-9 sm:ml-0"
            aria-label="Снять выбор"
            title="Снять выбор"
            onClick={onClear}
          >
            <X />
          </Button>
        </div>
      </div>

      <Dialog open={dialog === "category"} onOpenChange={(next) => (next ? null : close())}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Сменить категорию</DialogTitle>
            <DialogDescription>
              {countText(count)}: {who}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <CategoryPicker
              mode="field"
              categories={categories}
              value={targetCategory}
              onChange={setTargetCategory}
              canManage={permissions.structure}
              onCreated={(category) => {
                onCategoryCreated(category);
                setTargetCategory(category.id);
              }}
            />
            {targetRow ? (
              <p className="flex gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-950">
                <Info className="mt-0.5 size-4 shrink-0 text-primary" />
                <span>
                  <b>{categoryPathLabel(targetRow)}.</b>{" "}
                  {targetFields.length > 0
                    ? `Характеристики этой категории: ${targetFields.join(", ")}.`
                    : "У этой категории нет своих характеристик."}
                </span>
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Значения характеристик, которых нет в новой категории, не удаляются: они скрываются и вернутся вместе с
              категорией. Товары, у которых по такой характеристике сделаны варианты, останутся на месте.
            </p>
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </DialogBody>
          <DialogFooter className="flex-wrap">
            <Button
              variant="ghost"
              className="mr-auto max-sm:w-full max-sm:justify-start"
              disabled={busy}
              onClick={() =>
                void run(() => bulkSetCategory(selection, null), (changed) => `Убрано из категорий: ${countText(changed)}.`)
              }
            >
              Убрать категорию
            </Button>
            <Button variant="outline" disabled={busy} onClick={close}>
              Отмена
            </Button>
            <Button
              disabled={busy || !targetRow}
              onClick={() =>
                void run(
                  () => bulkSetCategory(selection, targetCategory),
                  (changed) => `Перенесено в «${targetRow ? categoryPathLabel(targetRow) : ""}»: ${countText(changed)}.`,
                )
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : null}
              Перенести {countText(count)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "price"} onOpenChange={(next) => (next ? null : close())}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Изменить цену</DialogTitle>
            <DialogDescription>
              {countText(count)}: {who}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div role="radiogroup" aria-label="Как менять цену" className="inline-flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-1">
              {PRICE_MODES.map((mode) => (
                <button
                  key={mode.key}
                  type="button"
                  role="radio"
                  aria-checked={priceMode === mode.key}
                  onClick={() => setPriceMode(mode.key)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-sm text-slate-600",
                    priceMode === mode.key && "bg-white font-semibold text-primary shadow-sm",
                  )}
                >
                  {mode.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1 text-sm">
                <span className="font-medium">
                  {priceMode === "set" ? "Новая цена" : priceMode === "percent" ? "Процент" : "Сумма"}
                </span>
                <span className="flex items-center gap-2">
                  <Input
                    autoFocus
                    inputMode="decimal"
                    className="w-40"
                    placeholder={PRICE_MODES.find((mode) => mode.key === priceMode)!.placeholder}
                    value={priceText}
                    onChange={(event) => setPriceText(event.target.value)}
                  />
                  <span className="text-muted-foreground">{PRICE_MODES.find((mode) => mode.key === priceMode)!.hint}</span>
                </span>
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Округлить</span>
                <select
                  className={cn(selectClassName, "w-44")}
                  value={rounding}
                  onChange={(event) => setRounding(event.target.value as PriceRounding)}
                >
                  {(Object.keys(PRICE_ROUNDING_LABELS) as PriceRounding[]).map((key) => (
                    <option key={key} value={key}>
                      {PRICE_ROUNDING_LABELS[key]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {priceChange && !priceInvalid && samples.length > 0 ? (
              <div className="overflow-hidden rounded-lg border">
                {samples.slice(0, 5).map((product) => {
                  const next = applyPriceChange(product.price, priceChange);
                  return (
                    <div key={product.id} className="flex items-center gap-3 border-t px-3 py-2 text-sm first:border-t-0">
                      <span className="min-w-0 flex-1 truncate">{product.name}</span>
                      <span className="text-muted-foreground">{money(product.price)}</span>
                      <span className="text-muted-foreground">→</span>
                      <span className={cn("font-semibold", next === null && "text-red-600")}>
                        {next === null ? "меньше нуля" : money(next)}
                      </span>
                    </div>
                  );
                })}
                {count > Math.min(samples.length, 5) ? (
                  <p className="border-t bg-slate-50 px-3 py-1.5 text-xs text-muted-foreground">
                    и ещё {countText(count - Math.min(samples.length, 5))} по тому же правилу
                  </p>
                ) : null}
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {priceMode === "set"
                ? "Свои цены вариантов сбросятся: все варианты будут стоить как товар."
                : "Свои цены вариантов меняются по тому же правилу."}{" "}
              Старая, зачёркнутая цена не меняется: она видна, только пока выше новой. Каждое изменение попадёт в журнал.
            </p>
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>
              Отмена
            </Button>
            <Button
              disabled={busy || priceInvalid}
              onClick={() =>
                priceChange &&
                void run(
                  () => bulkChangePrice(selection, priceChange),
                  (changed) => `Цена изменена (${priceChangeLabel(priceChange)}): ${countText(changed)}.`,
                )
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : null}
              {priceChange && !priceInvalid ? `${priceChangeLabel(priceChange)} — ${countText(count)}` : "Изменить цену"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {dialog === "ai" ? (
        <AiBulkDialog
          open
          onOpenChange={(next) => (next ? null : setDialog(null))}
          count={count}
          who={who}
          selection={selection}
          onStarted={(result) => {
            setDialog(null);
            onAiStarted(result);
          }}
        />
      ) : null}

      <Dialog open={dialog === "keywords"} onOpenChange={(next) => (next ? null : close())}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Добавить ключевые слова</DialogTitle>
            <DialogDescription>
              {countText(count)}: {who}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Слова через запятую</span>
              <Input
                autoFocus
                placeholder="как ещё называют товар, через запятую"
                value={keywordsText}
                onChange={(event) => setKeywordsText(event.target.value)}
              />
            </label>
            {keywords.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {keywords.map((word) => (
                  <span key={word} className="rounded-full bg-blue-50 px-2.5 py-0.5 text-sm text-primary">
                    {word}
                  </span>
                ))}
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Слова добавятся к тем, что уже есть у товара; повторы не добавятся. Слово для всей категории удобнее вписать
              один раз в «Как ещё ищут» у категории.
            </p>
            {keywords.length > MAX_BULK_KEYWORDS ? (
              <p className="text-sm text-red-600">За раз — не больше {MAX_BULK_KEYWORDS} слов.</p>
            ) : null}
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>
              Отмена
            </Button>
            <Button
              disabled={busy || keywords.length === 0 || keywords.length > MAX_BULK_KEYWORDS}
              onClick={() =>
                void run(
                  () => bulkAddKeywords(selection, keywords),
                  (changed) => `Ключевые слова добавлены: ${countText(changed)}.`,
                )
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : null}
              Добавить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "delete"} onOpenChange={(next) => (next ? null : close())}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Удалить {countText(count)}?</DialogTitle>
            <DialogDescription>{who}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <p className="flex gap-2 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-900">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600" />
              <span>
                Удаление нельзя отменить: пропадут фото, описания, варианты и штрих-коды. Если товар может вернуться в
                продажу, лучше <b>скрыть</b>: его не видно на сайте и боту, а карточка остаётся.
              </span>
            </p>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Для подтверждения впишите число товаров: {number(count)}</span>
              <Input
                autoFocus
                inputMode="numeric"
                className="w-32"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
              />
            </label>
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </DialogBody>
          <DialogFooter className="flex-wrap">
            {permissions.edit ? (
              <Button
                variant="outline"
                className="mr-auto max-sm:w-full"
                disabled={busy}
                onClick={() =>
                  void run(() => bulkSetStatus(selection, "hidden"), (changed) => `Скрыто: ${countText(changed)}.`)
                }
              >
                <EyeOff />
                Скрыть вместо удаления
              </Button>
            ) : null}
            <Button variant="outline" disabled={busy} onClick={close}>
              Отмена
            </Button>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={busy || !confirmMatches}
              onClick={() =>
                void run(() => bulkDeleteProducts(selection, count), (changed) => `Удалено: ${countText(changed)}.`)
              }
            >
              {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
              Удалить {countText(count)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
