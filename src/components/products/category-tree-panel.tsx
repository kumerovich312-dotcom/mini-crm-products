"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronRight, FolderOpen, Settings2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { NO_CATEGORY, flattenCategoryTree } from "@/modules/catalog/category-tree";
import type { Category } from "@/types/database";

// The category tree next to the products list: a click shows the category's products together
// with its subcategories. Changing the tree itself is on the categories page (the gear).

/** Above this many categories only the top level and the chosen branch start open. */
const OPEN_ALL_UP_TO = 30;

const countFormat = new Intl.NumberFormat("ru-RU");

export function CategoryTreePanel({
  categories,
  counts,
  uncategorizedCount,
  totalCount,
  selectedId,
  canManage,
  showHeader = true,
  onSelect,
}: {
  categories: Category[];
  /** Products directly in each category. */
  counts: Record<string, number>;
  uncategorizedCount: number;
  totalCount: number;
  /** "" for all products, NO_CATEGORY, or a category id. */
  selectedId: string;
  /** May open the categories page to change the tree. */
  canManage: boolean;
  showHeader?: boolean;
  onSelect: (id: string) => void;
}) {
  const rows = useMemo(() => flattenCategoryTree(categories), [categories]);

  // Products of a category together with its subcategories: what a click on it shows.
  const totals = useMemo(() => {
    const result = new Map<string, number>(rows.map((row) => [row.id, counts[row.id] ?? 0]));
    for (const row of [...rows].reverse()) {
      if (row.parent_id && result.has(row.parent_id)) {
        result.set(row.parent_id, (result.get(row.parent_id) ?? 0) + (result.get(row.id) ?? 0));
      }
    }
    return result;
  }, [counts, rows]);

  const [closed, setClosed] = useState<Set<string>>(() => {
    if (categories.length <= OPEN_ALL_UP_TO) return new Set();
    const open = new Set<string>();
    const byId = new Map(categories.map((category) => [category.id, category]));
    for (let current = byId.get(selectedId); current; current = current.parent_id ? byId.get(current.parent_id) : undefined) {
      open.add(current.id);
    }
    return new Set(rows.filter((row) => row.childCount > 0 && !open.has(row.id)).map((row) => row.id));
  });

  // A row is shown when none of the categories above it is folded.
  const visibleRows = useMemo(() => {
    const parents = new Map(rows.map((row) => [row.id, row.parent_id]));
    return rows.filter((row) => {
      for (let parent = row.parent_id; parent; parent = parents.get(parent) ?? null) {
        if (closed.has(parent)) return false;
      }
      return true;
    });
  }, [closed, rows]);

  function toggle(id: string) {
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const itemClass = (active: boolean) =>
    cn(
      "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
      active ? "bg-blue-50 font-medium text-primary" : "text-foreground hover:bg-slate-100",
    );

  return (
    <div className="space-y-1">
      {showHeader ? (
        <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-0.5">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Категории</span>
          {canManage ? (
            <Link
              href="/dashboard/categories"
              title="Настроить категории"
              aria-label="Настроить категории"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground"
            >
              <Settings2 className="size-4" />
            </Link>
          ) : null}
        </div>
      ) : null}

      <nav aria-label="Категории товаров" className="space-y-0.5">
        <div className="flex items-center">
          <button type="button" aria-current={selectedId === "" ? "true" : undefined} className={itemClass(selectedId === "")} onClick={() => onSelect("")}>
            <span className="min-w-0 flex-1 truncate">Все товары</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{countFormat.format(totalCount)}</span>
          </button>
        </div>

        {visibleRows.map((row) => {
          const active = selectedId === row.id;
          const total = totals.get(row.id) ?? 0;
          return (
            <div key={row.id} className="flex items-center" style={{ paddingLeft: row.depth * 14 }}>
              {row.childCount > 0 ? (
                <button
                  type="button"
                  className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-slate-100 hover:text-foreground"
                  aria-label={closed.has(row.id) ? `Раскрыть «${row.name}»` : `Свернуть «${row.name}»`}
                  aria-expanded={!closed.has(row.id)}
                  onClick={() => toggle(row.id)}
                >
                  <ChevronRight className={cn("size-3.5 transition-transform", !closed.has(row.id) && "rotate-90")} />
                </button>
              ) : (
                <span className="size-6 shrink-0" aria-hidden />
              )}
              <button
                type="button"
                aria-current={active ? "true" : undefined}
                title={row.path.join(" › ")}
                className={cn(itemClass(active), "pl-1.5", !row.is_active && "text-muted-foreground")}
                onClick={() => onSelect(row.id)}
              >
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className={cn("shrink-0 text-xs tabular-nums", total === 0 ? "text-slate-300" : "text-muted-foreground")}>
                  {countFormat.format(total)}
                </span>
              </button>
            </div>
          );
        })}

        {uncategorizedCount > 0 || selectedId === NO_CATEGORY ? (
          <div className="flex items-center border-t pt-1">
            <button
              type="button"
              aria-current={selectedId === NO_CATEGORY ? "true" : undefined}
              className={cn(itemClass(selectedId === NO_CATEGORY), selectedId !== NO_CATEGORY && "text-muted-foreground")}
              onClick={() => onSelect(NO_CATEGORY)}
            >
              <FolderOpen className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">Без категории</span>
              <span className="shrink-0 text-xs tabular-nums">{countFormat.format(uncategorizedCount)}</span>
            </button>
          </div>
        ) : null}

        {categories.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            Категорий пока нет.{" "}
            {canManage ? (
              <Link href="/dashboard/categories" className="text-primary hover:underline">
                Создать
              </Link>
            ) : null}
          </p>
        ) : null}
      </nav>
    </div>
  );
}
