"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { createCategoryQuick } from "@/modules/catalog/categories.actions";
import {
  MAX_CATEGORY_DEPTH,
  flattenCategoryTree,
  nextFreeCategoryCode,
  slugify,
} from "@/modules/catalog/category-tree";
import type { Category } from "@/types/database";

// A category made on the spot from the products list or a product card: a name and a place only.
// The code and the page address are filled in by the server; the rest is on the categories page.

export function CategoryQuickDialog({
  open,
  onOpenChange,
  categories,
  initialName,
  initialParentId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: Category[];
  initialName: string;
  /** Where the category goes unless the user changes it; null for the top level. */
  initialParentId: string | null;
  onCreated: (category: Category) => void;
}) {
  const [name, setName] = useState(initialName);
  const [parentId, setParentId] = useState(initialParentId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setParentId(initialParentId ?? "");
    setError(null);
  }, [initialName, initialParentId, open]);

  // Only categories that may still have subcategories can hold the new one.
  const parentOptions = useMemo(
    () =>
      flattenCategoryTree(categories)
        .filter((row) => row.depth < MAX_CATEGORY_DEPTH - 1)
        .map((row) => ({ id: row.id, label: `${"— ".repeat(row.depth)}${row.name}` })),
    [categories],
  );

  const trimmed = name.trim();
  const code = nextFreeCategoryCode(categories.map((category) => category.code));
  const baseSlug = slugify(trimmed);
  const slug = baseSlug && categories.some((category) => category.slug === baseSlug) ? `${baseSlug}-${code}` : baseSlug;
  const duplicate = categories.some(
    (category) =>
      (category.parent_id ?? "") === parentId && category.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!trimmed) {
      setError("Впишите название категории.");
      return;
    }
    if (duplicate) {
      setError(parentId ? "В этой категории уже есть подкатегория с таким названием." : "Категория с таким названием уже есть.");
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      const result = await createCategoryQuick({ name: trimmed, parentId: parentId || null });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onCreated(result.data);
      onOpenChange(false);
    } catch (caught) {
      logAppError("Category quick create failed", caught);
      setError(getErrorMessage(caught));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (isSaving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Новая категория</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="quick-category-name" className="text-sm font-medium">
                Название
              </label>
              <Input
                id="quick-category-name"
                autoFocus
                maxLength={120}
                value={name}
                placeholder="Например: Чайники"
                aria-invalid={Boolean(error) || undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="quick-category-parent" className="text-sm font-medium">
                Где будет
              </label>
              <select
                id="quick-category-parent"
                className={selectClassName}
                value={parentId}
                onChange={(event) => {
                  setParentId(event.target.value);
                  setError(null);
                }}
              >
                <option value="">Верхний уровень</option>
                {parentOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Не больше трёх уровней, например: Бытовая техника › Для кухни › Чайники.
              </p>
            </div>
            {error ? (
              <p className="rounded-md border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                {error}
              </p>
            ) : null}
            <p className="rounded-md border bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
              Код <span className="font-mono">{code || "—"}</span>
              {slug ? (
                <>
                  {" "}
                  и адрес страницы <span className="font-mono">{slug}</span>
                </>
              ) : (
                " и адрес страницы"
              )}{" "}
              подставятся сами. Картинку, описание и SEO можно добавить потом в «Настроить категории».
            </p>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isSaving} onClick={() => onOpenChange(false)}>
              Отмена
            </Button>
            <Button type="submit" disabled={isSaving || !trimmed}>
              {isSaving ? <Loader2 className="animate-spin" /> : null}
              Создать
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
