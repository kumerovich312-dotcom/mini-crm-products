"use client";

import Link from "next/link";
import { useState, type KeyboardEvent } from "react";
import { Info, Loader2, PencilLine, Plus, Settings2, X } from "lucide-react";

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
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { setCategorySearchWords } from "@/modules/catalog/categories.actions";
import {
  MAX_CATEGORY_SEARCH_WORDS,
  categoryPathLabel,
  categoryWithAncestors,
  fieldAppliesToCategory,
  flattenCategoryTree,
  normalizeCategorySearchWords,
} from "@/modules/catalog/category-tree";
import { addFieldToCategory, createFieldForCategory } from "@/modules/catalog/custom-fields.actions";
import type { Category, CustomField, CustomFieldType } from "@/types/database";

// Above the products list when a category is chosen: its characteristics (with "+ Характеристика")
// and the words it is also searched by ("Как ещё ищут"), both editable on the spot.

const FIELD_TYPES: Array<{ key: CustomFieldType; label: string }> = [
  { key: "text", label: "Текст" },
  { key: "number", label: "Число" },
  { key: "select", label: "Список" },
  { key: "boolean", label: "Да/нет" },
];

export function CategoryStrip({
  category,
  categories,
  customFields,
  canManage,
  onCategoryUpdated,
  onFieldSaved,
}: {
  category: Category;
  categories: Category[];
  customFields: CustomField[];
  /** May change categories and characteristics (catalog.structure). */
  canManage: boolean;
  onCategoryUpdated: (category: Category) => void;
  onFieldSaved: (field: CustomField) => void;
}) {
  const [fieldOpen, setFieldOpen] = useState(false);
  const tree = flattenCategoryTree(categories);
  const row = tree.find((item) => item.id === category.id);
  const path = row ? categoryPathLabel(row) : category.name;
  const fields = customFields.filter((field) => fieldAppliesToCategory(field, category.id, categories));
  // Words of the parent categories find these products too.
  const parents = [...categoryWithAncestors(categories, category.id)]
    .filter((id) => id !== category.id)
    .map((id) => categories.find((item) => item.id === id))
    .filter((item): item is Category => Boolean(item && item.search_words.length > 0));

  return (
    <div className="mt-3 space-y-2 rounded-lg border bg-slate-50/60 px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 font-medium">Характеристики:</span>
        {fields.length === 0 ? <span className="text-muted-foreground">пока нет</span> : null}
        {fields.map((field) => (
          <span
            key={field.id}
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[13px]",
              field.category_ids.length === 0 ? "bg-white text-slate-600 ring-1 ring-slate-200" : "bg-blue-50 text-blue-800",
            )}
            title={field.category_ids.length === 0 ? "Для всех товаров" : undefined}
          >
            {field.name}
            {field.unit ? <span className="text-xs opacity-70">, {field.unit}</span> : null}
            {field.category_ids.length === 0 ? <span className="text-xs text-muted-foreground">для всех</span> : null}
          </span>
        ))}
        {canManage ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-blue-300 bg-white px-2.5 py-0.5 text-[13px] font-medium text-primary hover:bg-blue-50"
            onClick={() => setFieldOpen(true)}
          >
            <Plus className="size-3.5" />
            Характеристика
          </button>
        ) : null}
        {canManage ? (
          <Link
            href="/dashboard/categories"
            className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
          >
            <Settings2 className="size-3.5" />
            Настроить категорию
          </Link>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-t border-dashed pt-2">
        <span className="mr-1 font-medium">Как ещё ищут:</span>
        {category.search_words.map((word) => (
          <span key={word} className="rounded-full bg-white px-2.5 py-0.5 text-[13px] text-slate-700 ring-1 ring-slate-200">
            {word}
          </span>
        ))}
        {category.search_words.length === 0 ? (
          <span className="text-muted-foreground">
            {canManage ? "не задано — например, «мобильник, смартфон»" : "не задано"}
          </span>
        ) : null}
        {canManage ? <SearchWordsEditor category={category} path={path} onSaved={onCategoryUpdated} /> : null}
        {parents.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            и от {parents.map((parent) => `«${parent.name}»: ${parent.search_words.join(", ")}`).join("; ")}
          </span>
        ) : null}
      </div>

      {canManage && fieldOpen ? (
        <CategoryFieldDialog
          open={fieldOpen}
          onOpenChange={setFieldOpen}
          category={category}
          path={path}
          categories={categories}
          customFields={customFields}
          onSaved={onFieldSaved}
        />
      ) : null}
    </div>
  );
}

/** "Как ещё ищут" as chips: Enter or a comma adds a word, × removes it. */
function SearchWordsEditor({
  category,
  path,
  onSaved,
}: {
  category: Category;
  path: string;
  onSaved: (category: Category) => void;
}) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function start(next: boolean) {
    if (next) {
      setWords(category.search_words);
      setText("");
      setError(null);
    }
    setOpen(next);
  }

  /** Words typed so far, with the unfinished one; null when they don't fit. */
  function collect(extra = text) {
    const { words: next, error: problem } = normalizeCategorySearchWords([...words, ...extra.split(/[,;]+/)]);
    setError(problem);
    return problem ? null : next;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      const next = collect();
      if (next) {
        setWords(next);
        setText("");
      }
    } else if (event.key === "Backspace" && !text && words.length > 0) {
      setWords(words.slice(0, -1));
    }
  }

  async function save() {
    const next = collect();
    if (!next) return;
    setBusy(true);
    const result = await setCategorySearchWords(category.id, next);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved(result.data);
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={start}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full border border-dashed border-blue-300 bg-white px-2.5 py-0.5 text-[13px] font-medium text-primary hover:bg-blue-50"
        >
          {category.search_words.length > 0 ? <PencilLine className="size-3.5" /> : <Plus className="size-3.5" />}
          {category.search_words.length > 0 ? "Изменить" : "Добавить"}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(34rem,calc(100vw-2rem))] p-4">
        <p className="font-semibold">Как ещё ищут «{category.name}»</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          По этим словам поиск в панели, на сайте и бот найдут все товары категории «{path}» и её подкатегорий. Вписывать
          их в каждую карточку не нужно.
        </p>
        <div className="mt-3 flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-white px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring">
          {words.map((word) => (
            <span key={word} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-2.5 pr-1 text-[13px]">
              {word}
              <button
                type="button"
                aria-label={`Убрать «${word}»`}
                className="rounded-full p-0.5 text-muted-foreground hover:bg-slate-200 hover:text-foreground"
                onClick={() => setWords(words.filter((item) => item !== word))}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <input
            autoFocus
            aria-label="Новое слово"
            className="min-w-32 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
            placeholder={words.length === 0 ? "мобильник, смартфон, phone" : "ещё слово"}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Слова через запятую или Enter, можно фразой. До {MAX_CATEGORY_SEARCH_WORDS} слов.
        </p>
        <p className="mt-3 flex gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-950">
          <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span>
            Слово для одного товара — в его карточке, «Ключевые слова». Бренды и написание для всего магазина («самсунг =
            samsung») — в «⋯ → Синонимы поиска».
          </span>
        </p>
        {error ? <p className="mt-2 text-sm text-red-600">{error}</p> : null}
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            Отмена
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Сохранить
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A characteristic for the category: one that exists elsewhere, or a new one in a few fields. */
function CategoryFieldDialog({
  open,
  onOpenChange,
  category,
  path,
  categories,
  customFields,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: Category;
  path: string;
  categories: Category[];
  customFields: CustomField[];
  onSaved: (field: CustomField) => void;
}) {
  const [name, setName] = useState("");
  const [fieldType, setFieldType] = useState<CustomFieldType>("select");
  const [unit, setUnit] = useState("");
  const [optionsText, setOptionsText] = useState("");
  const [scope, setScope] = useState<"category" | "all">("category");
  const [visible, setVisible] = useState(true);
  const [required, setRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tree = flattenCategoryTree(categories);
  const pathOf = (id: string) => {
    const row = tree.find((item) => item.id === id);
    return row ? categoryPathLabel(row) : "";
  };
  // Characteristics of other categories that this one doesn't have yet.
  const others = customFields.filter(
    (field) => field.category_ids.length > 0 && !fieldAppliesToCategory(field, category.id, categories),
  );
  const options = optionsText
    .split(/[,;\n]+/)
    .map((option) => option.trim())
    .filter((option, index, list) => option && list.indexOf(option) === index);

  async function addExisting(field: CustomField) {
    setBusy(true);
    setError(null);
    const result = await addFieldToCategory(field.id, category.id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved(result.data);
    onOpenChange(false);
  }

  async function create() {
    setError(null);
    if (!name.trim()) {
      setError("Впишите название, например «Материал».");
      return;
    }
    if (fieldType === "select" && options.length < 2) {
      setError("Для списка впишите хотя бы два значения через запятую.");
      return;
    }
    setBusy(true);
    const result = await createFieldForCategory({
      categoryId: scope === "category" ? category.id : null,
      name: name.trim(),
      fieldType,
      unit: fieldType === "number" ? unit.trim() || null : null,
      options: fieldType === "select" ? options : [],
      isRequired: required,
      isVisibleInApi: visible,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved(result.data);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Характеристика для «{path}»</DialogTitle>
          <DialogDescription>
            Появится в карточках товаров этой категории и её подкатегорий, в фильтрах и в поиске бота.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {others.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-sm font-medium">
                Уже есть — добавить в эту категорию <span className="font-normal text-muted-foreground">одним нажатием</span>
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {others.map((field) => (
                  <button
                    key={field.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void addExisting(field)}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-blue-300 bg-white px-2.5 py-0.5 text-[13px] font-medium text-primary hover:bg-blue-50 disabled:opacity-50"
                    title={`Сейчас у категорий: ${field.category_ids.map(pathOf).filter(Boolean).join(", ")}`}
                  >
                    <Plus className="size-3.5" />
                    {field.name}
                    <span className="text-xs font-normal text-muted-foreground">
                      {field.category_ids.map(pathOf).filter(Boolean).slice(0, 2).join(", ")}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="space-y-3">
            {others.length > 0 ? <h3 className="text-sm font-medium">Или новая</h3> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="text-muted-foreground">Название</span>
                <Input autoFocus placeholder="Материал" value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <div className="space-y-1 text-sm">
                <span className="text-muted-foreground">Тип</span>
                <div role="radiogroup" aria-label="Тип" className="flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-1">
                  {FIELD_TYPES.map((type) => (
                    <button
                      key={type.key}
                      type="button"
                      role="radio"
                      aria-checked={fieldType === type.key}
                      onClick={() => setFieldType(type.key)}
                      className={cn(
                        "flex-auto rounded-md px-2 py-1 text-sm text-slate-600",
                        fieldType === type.key && "bg-white font-semibold text-primary shadow-sm",
                      )}
                    >
                      {type.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {fieldType === "select" ? (
              <label className="block space-y-1 text-sm">
                <span className="text-muted-foreground">Значения через запятую</span>
                <Input
                  placeholder="пластик, металл, стекло"
                  value={optionsText}
                  onChange={(event) => setOptionsText(event.target.value)}
                />
              </label>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              {fieldType === "number" ? (
                <label className="space-y-1 text-sm">
                  <span className="text-muted-foreground">Единица</span>
                  <Input placeholder="см, Вт, г" value={unit} onChange={(event) => setUnit(event.target.value)} />
                </label>
              ) : null}
              <label className="space-y-1 text-sm">
                <span className="text-muted-foreground">Для каких товаров</span>
                <select
                  className={selectClassName}
                  value={scope}
                  onChange={(event) => setScope(event.target.value as "category" | "all")}
                >
                  <option value="category">«{category.name}» и подкатегории</option>
                  <option value="all">Все товары</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-blue-600"
                  checked={visible}
                  onChange={(event) => setVisible(event.target.checked)}
                />
                Показывать боту и сайту
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-blue-600"
                  checked={required}
                  onChange={(event) => setRequired(event.target.checked)}
                />
                Обязательная
              </label>
            </div>
          </section>
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
        </DialogBody>
        <DialogFooter className="flex-wrap items-center">
          <Link href="/dashboard/custom-fields" className="mr-auto text-xs text-muted-foreground hover:text-primary">
            Все характеристики
          </Link>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button disabled={busy} onClick={() => void create()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Добавить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
