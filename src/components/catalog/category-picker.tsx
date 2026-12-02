"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, Plus, Search, Settings2, X } from "lucide-react";

import { CategoryQuickDialog } from "@/components/catalog/category-quick-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { MAX_CATEGORY_DEPTH, NO_CATEGORY, flattenCategoryTree } from "@/modules/catalog/category-tree";
import type { Category } from "@/types/database";

// Category choice as a dropdown: search, the tree with product counts, and creating a category
// on the spot ("+" next to a row, "Создать «…»" when the search finds nothing, "Новая категория").
// Used as the first filter of the products list and as the category field of a product card.

/** Above this many categories only the top level and the chosen branch start open. */
const OPEN_ALL_UP_TO = 30;

const countFormat = new Intl.NumberFormat("ru-RU");

const normalize = (value: string) => value.trim().toLowerCase().replaceAll("ё", "е");
const capitalize = (value: string) => value.charAt(0).toLocaleUpperCase("ru") + value.slice(1);

type Item = { kind: "all" } | { kind: "none" } | { kind: "category"; id: string } | { kind: "create" };

const keyOf = (item: Item) => (item.kind === "category" ? item.id : item.kind);

export function CategoryPicker({
  mode,
  categories,
  value,
  onChange,
  counts,
  totalCount = 0,
  uncategorizedCount = 0,
  canManage,
  onCreated,
  disabled,
  id,
  className,
}: {
  /** filter: the products list ("Все товары", "Без категории", counts). field: a product's category. */
  mode: "filter" | "field";
  categories: Category[];
  /** "" (all products / nothing chosen), NO_CATEGORY (filter only) or a category id. */
  value: string;
  onChange: (value: string) => void;
  /** Products directly in each category; shown with those of the subcategories (filter mode). */
  counts?: Record<string, number>;
  totalCount?: number;
  uncategorizedCount?: number;
  /** May create categories and open their settings. */
  canManage: boolean;
  /** A new category was saved: the caller adds it to its list. It is chosen right after. */
  onCreated: (category: Category) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}) {
  const uid = useId();
  const listId = `${uid}-list`;
  const optionId = (key: string) => `${uid}-option-${key}`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ name: string; parentId: string | null } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => flattenCategoryTree(categories), [categories]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const selected = value && value !== NO_CATEGORY ? byId.get(value) : undefined;

  // What a click on a category shows: its products together with those of its subcategories.
  const totals = useMemo(() => {
    if (!counts) return null;
    const result = new Map<string, number>(rows.map((row) => [row.id, counts[row.id] ?? 0]));
    for (const row of [...rows].reverse()) {
      if (row.parent_id && result.has(row.parent_id)) {
        result.set(row.parent_id, (result.get(row.parent_id) ?? 0) + (result.get(row.id) ?? 0));
      }
    }
    return result;
  }, [counts, rows]);

  const search = normalize(query);
  const visibleRows = useMemo(() => {
    if (search) return rows.filter((row) => normalize(row.name).includes(search));
    const parents = new Map(rows.map((row) => [row.id, row.parent_id]));
    return rows.filter((row) => {
      for (let parent = row.parent_id; parent; parent = parents.get(parent) ?? null) {
        if (closed.has(parent)) return false;
      }
      return true;
    });
  }, [closed, rows, search]);

  const createName = capitalize(query.trim());
  const canCreateFromSearch = canManage && Boolean(search) && !rows.some((row) => normalize(row.name) === search);
  const showNone = mode === "filter" && !search && (uncategorizedCount > 0 || value === NO_CATEGORY);

  const items: Item[] = [];
  if (mode === "filter" && !search) items.push({ kind: "all" });
  for (const row of visibleRows) items.push({ kind: "category", id: row.id });
  if (showNone) items.push({ kind: "none" });
  if (canCreateFromSearch) items.push({ kind: "create" });
  // The highlighted item for the arrow keys; when it is filtered out, the first one.
  const active = items.some((item) => keyOf(item) === activeKey) ? activeKey : items[0] ? keyOf(items[0]) : null;

  useEffect(() => {
    if (!open || !active) return;
    listRef.current?.querySelector(`[data-key="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  /** A new category goes inside the chosen one, or next to it when that one is on the last level. */
  function defaultParent(): string | null {
    if (!selected) return null;
    if (selected.depth < MAX_CATEGORY_DEPTH - 1) return selected.id;
    return selected.parent_id && byId.has(selected.parent_id) ? selected.parent_id : null;
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) return;
    setQuery("");
    setActiveKey(value === "" ? (mode === "filter" ? "all" : null) : value);
    // Big trees start folded to the top level and the chosen branch.
    if (categories.length > OPEN_ALL_UP_TO) {
      const keep = new Set<string>();
      for (let row = selected; row; row = row.parent_id ? byId.get(row.parent_id) : undefined) keep.add(row.id);
      setClosed(new Set(rows.filter((row) => row.childCount > 0 && !keep.has(row.id)).map((row) => row.id)));
    } else {
      setClosed(new Set());
    }
  }

  function startCreate(name: string, parentId: string | null) {
    setOpen(false);
    setCreating({ name, parentId });
  }

  function pick(item: Item) {
    if (item.kind === "create") {
      startCreate(createName, defaultParent());
      return;
    }
    onChange(item.kind === "all" ? "" : item.kind === "none" ? NO_CATEGORY : item.id);
    setOpen(false);
  }

  function toggleFold(rowId: string) {
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const keys = items.map(keyOf);
      const index = active ? keys.indexOf(active) : -1;
      const next = event.key === "ArrowDown" ? Math.min(keys.length - 1, index + 1) : Math.max(0, index - 1);
      setActiveKey(keys[next] ?? null);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items.find((candidate) => keyOf(candidate) === active);
      if (item) pick(item);
    }
  }

  const label =
    mode === "filter"
      ? value === NO_CATEGORY
        ? "Без категории"
        : (selected?.name ?? "Все категории")
      : selected
        ? selected.path.join(" › ")
        : "Выберите категорию";
  const isFilterOn = mode === "filter" && value !== "";
  const parentForSearch = defaultParent();
  // Rows keep their counts in one column whether or not they have a "+".
  const plusSlot = canManage && !search ? <span className="size-6 shrink-0" aria-hidden /> : null;

  const optionClass = (isSelected: boolean, isActive: boolean, muted = false) =>
    cn(
      "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
      isSelected ? "bg-blue-50 font-medium text-primary" : isActive ? "bg-slate-100" : "",
      isSelected && isActive && "ring-1 ring-inset ring-blue-200",
      !isSelected && muted && "text-muted-foreground",
    );
  const countClass = (isSelected: boolean, count: number) =>
    cn(
      "shrink-0 text-xs tabular-nums",
      isSelected ? "text-primary" : count === 0 ? "text-slate-300" : "text-muted-foreground",
    );

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            id={id}
            disabled={disabled}
            title={selected ? selected.path.join(" › ") : undefined}
            aria-label={mode === "filter" ? `Категория: ${label}` : undefined}
            className={cn(
              "flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-white px-3 text-left text-sm shadow-sm transition-colors hover:border-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-muted-foreground data-[state=open]:border-primary data-[state=open]:ring-2 data-[state=open]:ring-blue-100",
              isFilterOn && "border-blue-200 bg-blue-50/60",
              className,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Folder className={cn("size-4 shrink-0", isFilterOn ? "text-primary" : "text-muted-foreground")} />
              <span
                className={cn(
                  "truncate",
                  isFilterOn && "font-medium text-primary",
                  mode === "field" && !selected && "text-muted-foreground",
                )}
              >
                {label}
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="flex w-[min(21rem,calc(100vw-1.5rem))] min-w-[min(var(--radix-popover-trigger-width),calc(100vw-1.5rem))] flex-col p-0"
          onOpenAutoFocus={(event) => {
            // On a phone the keyboard would cover the list: the search is focused only with a mouse.
            event.preventDefault();
            if (window.matchMedia("(hover: hover)").matches) inputRef.current?.focus();
          }}
        >
          <div className="border-b p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={inputRef}
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={active ? optionId(active) : undefined}
                aria-label="Найти категорию"
                placeholder="Найти категорию"
                maxLength={120}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleKeyDown}
                className="h-9 w-full rounded-md border border-input bg-white pl-8 pr-8 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-blue-100"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-slate-100 hover:text-foreground"
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Категории"
            className="max-h-[min(22rem,55vh)] overflow-y-auto p-1.5"
          >
            {mode === "filter" && !search ? (
              <div className="flex items-center gap-0.5">
                <span className="size-6 shrink-0" aria-hidden />
                <button
                  type="button"
                  role="option"
                  id={optionId("all")}
                  data-key="all"
                  tabIndex={-1}
                  aria-selected={value === ""}
                  className={optionClass(value === "", active === "all")}
                  onMouseMove={() => setActiveKey("all")}
                  onClick={() => pick({ kind: "all" })}
                >
                  <span className="min-w-0 flex-1 truncate">Все товары</span>
                  <span className={countClass(value === "", totalCount)}>{countFormat.format(totalCount)}</span>
                </button>
                {plusSlot}
              </div>
            ) : null}

            {visibleRows.map((row) => {
              const isSelected = value === row.id;
              const total = totals?.get(row.id);
              const canAddInside = canManage && !search && row.depth < MAX_CATEGORY_DEPTH - 1;
              const isClosed = closed.has(row.id);
              return (
                <div
                  key={row.id}
                  className="group flex items-center gap-0.5"
                  style={search ? undefined : { paddingLeft: row.depth * 14 }}
                >
                  {search ? null : row.childCount > 0 ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isClosed ? `Раскрыть «${row.name}»` : `Свернуть «${row.name}»`}
                      aria-expanded={!isClosed}
                      className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-slate-100 hover:text-foreground"
                      onClick={() => toggleFold(row.id)}
                    >
                      <ChevronRight className={cn("size-3.5 transition-transform", !isClosed && "rotate-90")} />
                    </button>
                  ) : (
                    <span className="size-6 shrink-0" aria-hidden />
                  )}
                  <button
                    type="button"
                    role="option"
                    id={optionId(row.id)}
                    data-key={row.id}
                    tabIndex={-1}
                    aria-selected={isSelected}
                    title={row.path.join(" › ")}
                    className={optionClass(isSelected, active === row.id, !row.is_active)}
                    onMouseMove={() => setActiveKey(row.id)}
                    onClick={() => pick({ kind: "category", id: row.id })}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {search && row.path.length > 1 ? (
                        <span className="text-muted-foreground">{row.path.slice(0, -1).join(" › ")} › </span>
                      ) : null}
                      {row.name}
                      {!row.is_active ? <span className="ml-1.5 text-xs text-muted-foreground">(скрыта)</span> : null}
                    </span>
                    {total !== undefined ? <span className={countClass(isSelected, total)}>{countFormat.format(total)}</span> : null}
                  </button>
                  {canAddInside ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Подкатегория в «${row.name}»`}
                      title={`Подкатегория в «${row.name}»`}
                      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition hover:bg-primary hover:text-white focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-70"
                      onClick={() => startCreate("", row.id)}
                    >
                      <Plus className="size-3.5" />
                    </button>
                  ) : (
                    plusSlot
                  )}
                </div>
              );
            })}

            {showNone ? (
              <div className="mt-1 flex items-center gap-0.5 border-t pt-1">
                <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground" aria-hidden>
                  <FolderOpen className="size-3.5" />
                </span>
                <button
                  type="button"
                  role="option"
                  id={optionId("none")}
                  data-key="none"
                  tabIndex={-1}
                  aria-selected={value === NO_CATEGORY}
                  className={optionClass(value === NO_CATEGORY, active === "none", true)}
                  onMouseMove={() => setActiveKey("none")}
                  onClick={() => pick({ kind: "none" })}
                >
                  <span className="min-w-0 flex-1 truncate">Без категории</span>
                  <span className={countClass(value === NO_CATEGORY, uncategorizedCount)}>
                    {countFormat.format(uncategorizedCount)}
                  </span>
                </button>
                {plusSlot}
              </div>
            ) : null}

            {search && visibleRows.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">Категории «{query.trim()}» нет.</p>
            ) : null}
            {!search && categories.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">Категорий пока нет.</p>
            ) : null}

            {canCreateFromSearch ? (
              <button
                type="button"
                role="option"
                id={optionId("create")}
                data-key="create"
                tabIndex={-1}
                aria-selected={false}
                className={cn(
                  "mt-1 flex w-full items-start gap-2 rounded-md px-2 py-2 text-left transition-colors",
                  active === "create" ? "bg-blue-100" : "bg-blue-50",
                )}
                onMouseMove={() => setActiveKey("create")}
                onClick={() => pick({ kind: "create" })}
              >
                <Plus className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-medium text-primary">Создать «{createName}»</span>
                  <span className="block text-xs text-muted-foreground">
                    {parentForSearch ? `внутри «${byId.get(parentForSearch)?.name}»` : "на верхнем уровне"} — место можно
                    поменять
                  </span>
                </span>
              </button>
            ) : null}
          </div>

          {canManage ? (
            <div className="flex items-center justify-between gap-2 border-t p-1.5">
              <button
                type="button"
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-blue-50"
                onClick={() => startCreate(createName, defaultParent())}
              >
                <Plus className="size-4" />
                Новая категория
              </button>
              <Link
                href="/dashboard/categories"
                className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground"
                onClick={() => setOpen(false)}
              >
                <Settings2 className="size-3.5" />
                Настроить
              </Link>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>

      <CategoryQuickDialog
        open={creating !== null}
        onOpenChange={(next) => {
          if (!next) setCreating(null);
        }}
        categories={categories}
        initialName={creating?.name ?? ""}
        initialParentId={creating?.parentId ?? null}
        onCreated={(category) => {
          onCreated(category);
          onChange(category.id);
        }}
      />
    </>
  );
}
