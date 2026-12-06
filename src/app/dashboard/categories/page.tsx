"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Edit3,
  FolderPlus,
  FolderTree,
  Loader2,
  MoreHorizontal,
  PackagePlus,
  Plus,
  Power,
  Trash2,
} from "lucide-react";

import { CategoryDialog } from "@/components/catalog/category-dialog";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  deleteCategory,
  listCategoriesWithCounts,
  moveCategory,
  setCategoryActive,
  type CategoryItem,
} from "@/modules/catalog/categories.actions";
import { MAX_CATEGORY_DEPTH, flattenCategoryTree } from "@/modules/catalog/category-tree";

type DialogState = { open: boolean; editing: CategoryItem | null; parentId: string | null };

export default function CategoriesPage() {
  const [companyId, setCompanyId] = useState("");
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>({ open: false, editing: null, parentId: null });

  const loadCategories = useCallback(async () => {
    const result = await listCategoriesWithCounts();
    if (!result.ok) {
      setPageError(result.error);
      setIsLoading(false);
      return;
    }
    setCompanyId(result.data.companyId);
    setCategories(result.data.categories);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  // Tree order, products including subcategories, and place among siblings for the up/down items.
  const { rows, totals, siblingPlace } = useMemo(() => {
    const rows = flattenCategoryTree(categories);
    const totals = new Map<string, number>();
    const childSums = new Map<string, number>();
    for (const row of [...rows].reverse()) {
      const total = row.productsCount + (childSums.get(row.id) ?? 0);
      totals.set(row.id, total);
      if (row.parent_id) childSums.set(row.parent_id, (childSums.get(row.parent_id) ?? 0) + total);
    }
    const groups = new Map<string | null, string[]>();
    for (const row of rows) {
      const list = groups.get(row.parent_id ?? null) ?? [];
      list.push(row.id);
      groups.set(row.parent_id ?? null, list);
    }
    const siblingPlace = new Map<string, { first: boolean; last: boolean }>();
    for (const list of groups.values()) {
      list.forEach((id, index) => siblingPlace.set(id, { first: index === 0, last: index === list.length - 1 }));
    }
    return { rows, totals, siblingPlace };
  }, [categories]);

  // Rows under a folded category are hidden.
  const visibleRows = useMemo(() => {
    const visible: typeof rows = [];
    let hideBelow: number | null = null;
    for (const row of rows) {
      if (hideBelow !== null && row.depth > hideBelow) continue;
      hideBelow = null;
      visible.push(row);
      if (collapsed.has(row.id) && row.childCount > 0) hideBelow = row.depth;
    }
    return visible;
  }, [rows, collapsed]);

  function toggleFold(id: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setPageError(null);
    const result = await action();
    if (!result.ok) setPageError(result.error);
    await loadCategories();
  }

  function remove(category: CategoryItem) {
    const products = category.productsCount;
    const question =
      `Удалить категорию «${category.name}»?` +
      (products > 0 ? `\n${products} тов. останутся без категории.` : "");
    if (!window.confirm(question)) return;
    void run(() => deleteCategory(category.id));
  }

  return (
    <>
      <PageHeader
        title="Категории"
        back={{ href: "/dashboard/products", label: "Товары" }}
        description="До трёх уровней: например, Техника › Для кухни › Чайники. Перенос товара в другую категорию артикул не меняет."
        action={
          <Button onClick={() => setDialog({ open: true, editing: null, parentId: null })} disabled={isLoading}>
            <Plus />
            Добавить категорию
          </Button>
        }
      />

      {pageError ? (
        <div className="mb-4 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{pageError}</div>
      ) : null}

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            {/* On a phone the three columns fit the screen: name, how many products, «изменить» and «⋯». */}
            <table className="w-full border-collapse text-sm sm:min-w-[560px]">
              <thead className="border-b bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-3 font-medium sm:px-4">Категория</th>
                  <th className="px-2 py-3 text-right font-medium sm:w-24 sm:px-3">
                    <span className="sm:hidden" aria-hidden>
                      Тов.
                    </span>
                    <span className="sr-only sm:not-sr-only">Товаров</span>
                  </th>
                  <th className="py-3 sm:w-40 sm:px-4">
                    <span className="sr-only">Действия</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td className="px-4 py-10 text-center text-muted-foreground" colSpan={4}>
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="size-4 animate-spin" />
                        Загрузка категорий
                      </span>
                    </td>
                  </tr>
                ) : null}
                {!isLoading && rows.length === 0 ? (
                  <tr>
                    <td className="px-4 py-10 text-center text-muted-foreground" colSpan={4}>
                      Категорий пока нет. Начните с верхнего уровня, например «Посуда» или «Электроника».
                    </td>
                  </tr>
                ) : null}
                {!isLoading
                  ? visibleRows.map((row) => {
                      const isFolded = collapsed.has(row.id);
                      const total = totals.get(row.id) ?? row.productsCount;
                      const place = siblingPlace.get(row.id) ?? { first: true, last: true };
                      const canAddChild = row.depth + 1 < MAX_CATEGORY_DEPTH;

                      return (
                        <tr key={row.id} className="border-t first:border-t-0 hover:bg-slate-50/70">
                          <td className="py-2.5 pl-3 pr-1 sm:px-4">
                            {/* A level is indented half as much on a phone, so a third-level name still has room. */}
                            <div
                              className="flex items-center gap-2 pl-[calc(var(--depth)*14px)] sm:pl-[calc(var(--depth)*28px)]"
                              style={{ "--depth": row.depth } as CSSProperties}
                            >
                              {row.childCount > 0 ? (
                                <button
                                  type="button"
                                  className="-my-1.5 -ml-1.5 flex size-9 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-slate-100 hover:text-foreground sm:m-0 sm:size-6"
                                  aria-expanded={!isFolded}
                                  aria-label={isFolded ? `Показать подкатегории «${row.name}»` : `Скрыть подкатегории «${row.name}»`}
                                  onClick={() => toggleFold(row.id)}
                                >
                                  <ChevronRight className={cn("size-4 transition-transform", !isFolded && "rotate-90")} />
                                </button>
                              ) : (
                                <span className="h-6 w-[30px] shrink-0 sm:w-6" />
                              )}
                              {row.imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={row.imageUrl} alt="" className="size-8 shrink-0 rounded-md border object-cover" />
                              ) : (
                                <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
                                  <FolderTree className="size-4" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span
                                    className={cn(
                                      "line-clamp-2 font-medium [overflow-wrap:anywhere]",
                                      row.is_active ? "text-foreground" : "text-muted-foreground",
                                    )}
                                  >
                                    {row.name}
                                  </span>
                                  {row.is_active ? null : <Badge className="shrink-0 bg-slate-100 text-slate-600">выключена</Badge>}
                                </div>
                                <div className="truncate font-mono text-xs text-muted-foreground">/{row.slug}</div>
                              </div>
                            </div>
                          </td>
                          {/* Like a folder: everything inside, subcategories included. */}
                          <td
                            className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums sm:px-3"
                            title={row.childCount > 0 ? `В самой категории: ${row.productsCount}, с подкатегориями: ${total}` : undefined}
                          >
                            {total}
                          </td>
                          <td className="py-2.5 pr-1.5 sm:px-4">
                            {/* A phone keeps «изменить» and «⋯»; the two «добавить» buttons move into the menu. */}
                            <div className="flex justify-end [&_a]:size-9 [&_button]:size-9 lg:[&_a]:size-8 lg:[&_button]:size-8">
                              {canAddChild ? (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="hidden sm:inline-flex"
                                  title="Добавить подкатегорию"
                                  aria-label={`Добавить подкатегорию в «${row.name}»`}
                                  onClick={() => setDialog({ open: true, editing: null, parentId: row.id })}
                                >
                                  <FolderPlus />
                                </Button>
                              ) : null}
                              <Button variant="ghost" size="icon" className="hidden sm:inline-flex" asChild>
                                <Link
                                  href={`/dashboard/products/new?category=${row.id}`}
                                  title="Добавить товар в эту категорию"
                                  aria-label={`Добавить товар в категорию «${row.name}»`}
                                >
                                  <PackagePlus />
                                </Link>
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Изменить"
                                aria-label={`Изменить категорию «${row.name}»`}
                                onClick={() => setDialog({ open: true, editing: row, parentId: null })}
                              >
                                <Edit3 />
                              </Button>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" aria-label={`Ещё действия с «${row.name}»`}>
                                    <MoreHorizontal />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent>
                                  {canAddChild ? (
                                    <DropdownMenuItem
                                      className="sm:hidden"
                                      onSelect={() => setDialog({ open: true, editing: null, parentId: row.id })}
                                    >
                                      <FolderPlus />
                                      Добавить подкатегорию
                                    </DropdownMenuItem>
                                  ) : null}
                                  <DropdownMenuItem className="sm:hidden" asChild>
                                    <Link href={`/dashboard/products/new?category=${row.id}`}>
                                      <PackagePlus />
                                      Добавить товар
                                    </Link>
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator className="sm:hidden" />
                                  <DropdownMenuItem disabled={place.first} onSelect={() => void run(() => moveCategory(row.id, "up"))}>
                                    <ArrowUp />
                                    Выше
                                  </DropdownMenuItem>
                                  <DropdownMenuItem disabled={place.last} onSelect={() => void run(() => moveCategory(row.id, "down"))}>
                                    <ArrowDown />
                                    Ниже
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onSelect={() => void run(() => setCategoryActive(row.id, !row.is_active))}>
                                    <Power />
                                    {row.is_active ? "Выключить" : "Включить"}
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem destructive onSelect={() => remove(row)}>
                                    <Trash2 />
                                    Удалить
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  : null}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {companyId ? (
        <CategoryDialog
          open={dialog.open}
          onOpenChange={(open) => setDialog((current) => ({ ...current, open }))}
          companyId={companyId}
          categories={categories}
          editing={dialog.editing}
          parentId={dialog.parentId}
          onSaved={() => void loadCategories()}
        />
      ) : null}
    </>
  );
}
