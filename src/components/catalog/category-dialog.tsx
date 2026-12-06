"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ImageIcon, Loader2, Trash2, UploadCloud } from "lucide-react";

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
import { selectClassName } from "@/components/ui/select-style";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { mediaPublicUrl, uploadMediaFile } from "@/lib/media-client";
import { cn } from "@/lib/utils";
import { createCategory, updateCategory, type CategoryItem } from "@/modules/catalog/categories.actions";
import {
  MAX_CATEGORY_DEPTH,
  SLUG_PATTERN,
  branchHeight,
  categoryWithDescendants,
  flattenCategoryTree,
  nextFreeCategoryCode,
  normalizeCategorySearchWords,
  slugify,
} from "@/modules/catalog/category-tree";

const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

type FormState = {
  name: string;
  parentId: string;
  code: string;
  isActive: boolean;
  slug: string;
  description: string;
  imagePath: string | null;
  seoTitle: string;
  seoDescription: string;
  /** "Как ещё ищут", comma separated. */
  searchWords: string;
};

type FieldErrors = Partial<Record<"name" | "code" | "slug" | "searchWords", string>>;

function initialForm(editing: CategoryItem | null, parentId: string | null, categories: CategoryItem[]): FormState {
  if (editing) {
    return {
      name: editing.name,
      parentId: editing.parent_id ?? "",
      code: editing.code,
      isActive: editing.is_active,
      slug: editing.slug,
      description: editing.description ?? "",
      imagePath: editing.image_path,
      seoTitle: editing.seo_title ?? "",
      seoDescription: editing.seo_description ?? "",
      searchWords: editing.search_words.join(", "),
    };
  }
  return {
    name: "",
    parentId: parentId ?? "",
    code: nextFreeCategoryCode(categories.map((category) => category.code)),
    isActive: true,
    slug: "",
    description: "",
    imagePath: null,
    seoTitle: "",
    seoDescription: "",
    searchWords: "",
  };
}

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <span className={cn("text-xs", value.length > max ? "text-red-600" : "text-muted-foreground")}>
      {value.length} / {max}
    </span>
  );
}

/**
 * Create or edit a category: place in the tree and the fields for its website page.
 * The category code (001, 002…) is kept for the API and filled in by itself; SKUs no longer use it.
 */
export function CategoryDialog({
  open,
  onOpenChange,
  companyId,
  categories,
  editing,
  parentId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companyId: string;
  categories: CategoryItem[];
  editing: CategoryItem | null;
  /** New category: where it goes. Ignored when editing. */
  parentId: string | null;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => initialForm(editing, parentId, categories));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [siteOpen, setSiteOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Fresh form every time the window opens.
  useEffect(() => {
    if (!open) return;
    const next = initialForm(editing, parentId, categories);
    setForm(next);
    setErrors({});
    setSaveError(null);
    setSiteOpen(Boolean(editing && (next.description || next.imagePath || next.seoTitle || next.seoDescription)));
    // Only on open: the category list refreshes after saving and must not reset the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, parentId]);

  // Parents the category may go under: not itself or its subcategories, and the tree stays within three levels.
  const parentOptions = useMemo(() => {
    const excluded = editing ? categoryWithDescendants(categories, editing.id) : new Set<string>();
    const height = editing ? branchHeight(categories, editing.id) : 1;
    return flattenCategoryTree(categories)
      .filter((row) => !excluded.has(row.id))
      .map((row) => ({ row, fits: row.depth + 1 + height <= MAX_CATEGORY_DEPTH }));
  }, [categories, editing]);

  function update<K extends keyof FormState>(field: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [field]: value }));
    if (field === "name" || field === "code" || field === "slug" || field === "searchWords") {
      setErrors((current) => ({ ...current, [field]: undefined }));
    }
  }

  function validate() {
    const next: FieldErrors = {};
    const code = form.code.trim();
    const slug = form.slug.trim().toLowerCase();
    if (!form.name.trim()) next.name = "Введите название.";
    // The code is filled in by itself; this only fails when all 999 codes are taken.
    if (!/^\d{3}$/.test(code)) next.code = "Категорий уже 999 — больше создать нельзя.";
    else {
      const sameCode = categories.find((category) => category.id !== editing?.id && category.code === code);
      if (sameCode) next.code = "Категорию только что создали в другом окне. Закройте окно и откройте снова.";
    }
    if (slug && !SLUG_PATTERN.test(slug)) next.slug = "Только латинские буквы, цифры и дефис.";
    const words = normalizeCategorySearchWords(form.searchWords.split(","));
    if (words.error) next.searchWords = words.error;
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function nextSortOrder(parent: string | null) {
    const siblings = categories.filter((category) => (category.parent_id ?? null) === parent && category.id !== editing?.id);
    return Math.max(0, ...siblings.map((category) => category.sort_order)) + 1;
  }

  async function handleImage(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    const extension = IMAGE_TYPES[file.type];
    if (!extension) {
      setSaveError("Картинка: загрузите PNG, JPG или WebP.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setSaveError("Картинка: файл больше 5 МБ.");
      return;
    }
    setSaveError(null);
    setIsUploading(true);
    try {
      const upload = await uploadMediaFile(`${companyId}/categories/category-${Date.now()}.${extension}`, file);
      if (upload.error !== null) setSaveError(upload.error);
      else update("imagePath", upload.path);
    } catch (exception) {
      logAppError("Category image upload error", exception);
      setSaveError(getErrorMessage(exception));
    } finally {
      setIsUploading(false);
    }
  }

  async function save() {
    if (!validate()) return;
    setIsSaving(true);
    setSaveError(null);

    const parent = form.parentId || null;
    const sortOrder =
      editing && (editing.parent_id ?? null) === parent ? editing.sort_order : nextSortOrder(parent);
    const payload = {
      name: form.name.trim(),
      code: form.code.trim(),
      sortOrder,
      isActive: form.isActive,
      parentId: parent,
      slug: form.slug.trim().toLowerCase(),
      description: form.description,
      imagePath: form.imagePath,
      seoTitle: form.seoTitle,
      seoDescription: form.seoDescription,
      searchWords: normalizeCategorySearchWords(form.searchWords.split(",")).words,
    };

    const result = editing ? await updateCategory(editing.id, payload) : await createCategory(payload);
    setIsSaving(false);
    if (!result.ok) {
      setSaveError(result.error);
      return;
    }
    onOpenChange(false);
    onSaved();
  }

  const slugPlaceholder = slugify(form.name) || "zhenskaya-obuv";

  return (
    <Dialog open={open} onOpenChange={(next) => !isSaving && onOpenChange(next)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{editing ? "Категория" : "Новая категория"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            До трёх уровней: например, Бытовая техника › Для кухни › Чайники.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor="category-name">
              Название
            </label>
            <Input
              id="category-name"
              autoFocus
              value={form.name}
              placeholder="Например: Чайники"
              onChange={(event) => update("name", event.target.value)}
            />
            {errors.name ? <p className="text-xs text-red-600">{errors.name}</p> : null}
          </div>

          <div className="space-y-1.5">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="category-parent">
                Где находится
              </label>
              <select
                id="category-parent"
                className={selectClassName}
                value={form.parentId}
                onChange={(event) => update("parentId", event.target.value)}
              >
                <option value="">Верхний уровень</option>
                {parentOptions.map(({ row, fits }) => (
                  <option key={row.id} value={row.id} disabled={!fits}>
                    {"— ".repeat(row.depth + 1)}
                    {row.name}
                    {fits ? "" : " (уровней не хватит)"}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {errors.code ? <p className="-mt-2 text-xs text-red-600">{errors.code}</p> : null}

          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor="category-search-words">
              Как ещё ищут
            </label>
            <Input
              id="category-search-words"
              value={form.searchWords}
              placeholder="Например: электрочайник, чайник, kettle"
              onChange={(event) => update("searchWords", event.target.value)}
            />
            {errors.searchWords ? (
              <p className="text-xs text-red-600">{errors.searchWords}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Через запятую. По этим словам поиск и боты найдут все товары категории и её подкатегорий.
              </p>
            )}
          </div>

          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-blue-600"
              checked={form.isActive}
              onChange={(event) => update("isActive", event.target.checked)}
            />
            Категория включена
          </label>

          <div className="rounded-lg border">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              aria-expanded={siteOpen}
              onClick={() => setSiteOpen((value) => !value)}
            >
              <span>
                <span className="block text-sm font-medium">Для сайта</span>
                <span className="block text-xs text-muted-foreground">Адрес страницы, описание, картинка, SEO</span>
              </span>
              <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", siteOpen && "rotate-180")} />
            </button>

            {siteOpen ? (
              <div className="space-y-4 border-t px-4 py-4">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="category-slug">
                    Адрес страницы
                  </label>
                  <div className="flex items-center rounded-md border border-input bg-white focus-within:ring-2 focus-within:ring-ring">
                    <span className="pl-3 font-mono text-sm text-muted-foreground">/catalog/</span>
                    <input
                      id="category-slug"
                      className="h-10 min-w-0 flex-1 rounded-md bg-transparent pr-3 font-mono text-sm outline-none placeholder:text-muted-foreground"
                      value={form.slug}
                      placeholder={slugPlaceholder}
                      onChange={(event) => update("slug", event.target.value)}
                    />
                  </div>
                  {errors.slug ? (
                    <p className="text-xs text-red-600">{errors.slug}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">Пусто — возьмём из названия.</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="category-description">
                    Описание
                  </label>
                  <Textarea
                    id="category-description"
                    className="min-h-24"
                    value={form.description}
                    placeholder="Пара абзацев о категории для страницы сайта"
                    onChange={(event) => update("description", event.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <span className="text-sm font-medium">Картинка</span>
                  <div className="flex items-center gap-3">
                    <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-slate-50">
                      {form.imagePath ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={mediaPublicUrl(form.imagePath)} alt="" className="size-full object-cover" />
                      ) : (
                        <ImageIcon className="size-5 text-muted-foreground" />
                      )}
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(event) => void handleImage(event.target.files?.[0])}
                    />
                    <Button type="button" variant="outline" size="sm" disabled={isUploading} onClick={() => fileRef.current?.click()}>
                      {isUploading ? <Loader2 className="animate-spin" /> : <UploadCloud />}
                      {form.imagePath ? "Заменить" : "Загрузить"}
                    </Button>
                    {form.imagePath ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => update("imagePath", null)}>
                        <Trash2 />
                        Убрать
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">PNG, JPG или WebP, до 5 МБ.</p>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium" htmlFor="category-seo-title">
                      SEO-заголовок
                    </label>
                    <Counter value={form.seoTitle} max={120} />
                  </div>
                  <Input
                    id="category-seo-title"
                    value={form.seoTitle}
                    placeholder={form.name ? `${form.name} — купить` : "Заголовок страницы в поиске Google"}
                    onChange={(event) => update("seoTitle", event.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium" htmlFor="category-seo-description">
                      SEO-описание
                    </label>
                    <Counter value={form.seoDescription} max={300} />
                  </div>
                  <Textarea
                    id="category-seo-description"
                    className="min-h-20"
                    value={form.seoDescription}
                    placeholder="Одна-две фразы под заголовком в результатах поиска"
                    onChange={(event) => update("seoDescription", event.target.value)}
                  />
                </div>
              </div>
            ) : null}
          </div>

          {saveError ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{saveError}</p> : null}
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            Отмена
          </Button>
          <Button onClick={() => void save()} disabled={isSaving || isUploading}>
            {isSaving ? <Loader2 className="animate-spin" /> : null}
            {editing ? "Сохранить" : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
