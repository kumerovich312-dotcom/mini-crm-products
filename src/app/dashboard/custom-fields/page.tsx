"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Braces, Edit3, Eye, EyeOff, Loader2, MoreHorizontal, Plus, ShieldCheck, ShieldOff, Trash2, X } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { categoryPathLabel, categoryWithAncestors, flattenCategoryTree } from "@/modules/catalog/category-tree";
import type { Category, CustomField as DatabaseCustomField, CustomFieldType } from "@/types/database";

import {
  createCustomField,
  deleteCustomField,
  loadCustomFieldsPage,
  setCustomFieldRequired,
  setCustomFieldVisibleInApi,
  updateCustomField,
} from "@/modules/catalog/custom-fields.actions";

type CustomFieldForm = {
  name: string;
  key: string;
  type: CustomFieldType;
  unit: string;
  required: boolean;
  showInApi: boolean;
  order: string;
  optionsText: string;
  /** true: the characteristic applies to every product; false: only to the chosen categories. */
  forAllCategories: boolean;
  categoryIds: string[];
};

const fieldTypes: CustomFieldType[] = ["text", "number", "select", "boolean"];

const fieldTypeLabels: Record<CustomFieldType, string> = {
  text: "Текст",
  number: "Число",
  select: "Список",
  boolean: "Да / Нет",
};

const emptyForm: CustomFieldForm = {
  name: "",
  key: "",
  type: "text",
  unit: "",
  required: false,
  showInApi: true,
  order: "1",
  optionsText: "",
  forAllCategories: true,
  categoryIds: [],
};

const selectClass = selectClassName;

function boolBadge(value: boolean, trueLabel: string, falseLabel: string, title?: string) {
  return (
    <Badge className={value ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-700"} title={title}>
      {value ? trueLabel : falseLabel}
    </Badge>
  );
}

function getFieldOptions(field: DatabaseCustomField) {
  if (!Array.isArray(field.options)) {
    return [];
  }

  return field.options.filter((option): option is string => typeof option === "string");
}

export default function CustomFieldsPage() {
  const [fields, setFields] = useState<DatabaseCustomField[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CustomFieldForm>(emptyForm);
  const [errors, setErrors] = useState<Partial<Record<keyof CustomFieldForm, string>>>({});

  const sortedFields = useMemo(
    () => [...fields].sort((first, second) => first.sort_order - second.sort_order),
    [fields],
  );
  const isEditing = editingId !== null;
  const categoryRows = useMemo(() => flattenCategoryTree(categories), [categories]);

  function showError(message: string) {
    setPageError(message);
    window.alert(message);
  }

  const loadFields = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);

    const result = await loadCustomFieldsPage();

    if (!result.ok) {
      setFields([]);
      setIsLoading(false);
      setPageError(result.error);
      window.alert(result.error);
      return;
    }

    setFields(result.data.fields);
    setCategories(result.data.categories);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadFields();
  }, [loadFields]);

  function openCreateDialog() {
    setEditingId(null);
    setForm({ ...emptyForm, order: String(fields.length + 1) });
    setErrors({});
    setIsDialogOpen(true);
  }

  function openEditDialog(field: DatabaseCustomField) {
    setEditingId(field.id);
    setForm({
      name: field.name,
      key: field.key,
      type: field.field_type,
      unit: field.unit ?? "",
      required: field.is_required,
      showInApi: field.is_visible_in_api,
      order: String(field.sort_order),
      optionsText: getFieldOptions(field).join("\n"),
      forAllCategories: field.category_ids.length === 0,
      categoryIds: field.category_ids,
    });
    setErrors({});
    setIsDialogOpen(true);
  }

  function closeDialog() {
    setIsDialogOpen(false);
    setEditingId(null);
    setErrors({});
  }

  function updateForm<K extends keyof CustomFieldForm>(field: K, value: CustomFieldForm[K]) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function parseOptions() {
    return form.optionsText
      .split("\n")
      .map((option) => option.trim())
      .filter(Boolean);
  }

  function validateForm() {
    const nextErrors: Partial<Record<keyof CustomFieldForm, string>> = {};
    const normalizedName = form.name.trim().toLowerCase();
    const normalizedKey = form.key.trim();
    const sortOrder = Number(form.order);

    if (!form.name.trim()) {
      nextErrors.name = "Название не должно быть пустым";
    }

    if (!normalizedKey) {
      nextErrors.key = "Ключ не должен быть пустым";
    } else if (!/^[a-zA-Z0-9_]+$/.test(normalizedKey)) {
      nextErrors.key = "Ключ: только латиница, цифры и underscore";
    }

    if (!fieldTypes.includes(form.type)) {
      nextErrors.type = "Выберите корректный тип поля";
    }

    const duplicateName = fields.some(
      (field) => field.id !== editingId && field.name.trim().toLowerCase() === normalizedName,
    );
    const duplicateKey = fields.some((field) => field.id !== editingId && field.key === normalizedKey);

    if (duplicateName) {
      nextErrors.name = "Поле с таким названием уже есть";
    }

    if (duplicateKey) {
      nextErrors.key = "Поле с таким ключом уже есть";
    }

    if (!form.order.trim() || Number.isNaN(sortOrder) || !Number.isInteger(sortOrder)) {
      nextErrors.order = "Порядок должен быть числом";
    }

    if (form.type === "select" && parseOptions().length < 2) {
      nextErrors.optionsText = "Для списка нужно минимум 2 варианта";
    }

    if (!form.forAllCategories && form.categoryIds.length === 0) {
      nextErrors.categoryIds = "Выберите хотя бы одну категорию или «Для всех товаров»";
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  function toggleCategory(id: string, checked: boolean) {
    updateForm(
      "categoryIds",
      checked ? [...form.categoryIds, id] : form.categoryIds.filter((item) => item !== id),
    );
  }

  /** "Обувь, Одежда › Куртки" for the table. */
  function fieldCategoriesText(field: DatabaseCustomField) {
    return field.category_ids
      .map((id) => categoryRows.find((row) => row.id === id))
      .filter((row) => row !== undefined)
      .map((row) => categoryPathLabel(row))
      .join(", ");
  }

  async function saveField() {
    if (!validateForm()) {
      return;
    }

    setIsSaving(true);
    setPageError(null);

    const payload = {
      name: form.name.trim(),
      key: form.key.trim(),
      fieldType: form.type,
      unit: form.unit.trim() || null,
      options: form.type === "select" ? parseOptions() : [],
      isRequired: form.required,
      isVisibleInApi: form.showInApi,
      sortOrder: Number(form.order),
      categoryIds: form.forAllCategories ? [] : form.categoryIds,
    };

    const result = editingId ? await updateCustomField(editingId, payload) : await createCustomField(payload);

    if (!result.ok) {
      showError(result.error);
      setIsSaving(false);
      return;
    }

    closeDialog();
    await loadFields();
    setIsSaving(false);
  }

  async function deleteField(id: string) {
    if (!window.confirm("Удалить пользовательское поле?")) {
      return;
    }

    setPageError(null);

    const result = await deleteCustomField(id);

    if (!result.ok) {
      showError(result.error);
      return;
    }

    await loadFields();
  }

  async function toggleRequired(field: DatabaseCustomField) {
    setPageError(null);

    const result = await setCustomFieldRequired(field.id, !field.is_required);

    if (!result.ok) {
      showError(result.error);
      return;
    }

    await loadFields();
  }

  async function toggleShowInApi(field: DatabaseCustomField) {
    setPageError(null);

    const result = await setCustomFieldVisibleInApi(field.id, !field.is_visible_in_api);

    if (!result.ok) {
      showError(result.error);
      return;
    }

    await loadFields();
  }

  return (
    <>
      <PageHeader
        title="Характеристики товаров"
        back={{ href: "/dashboard/products", label: "Товары" }}
        description="Дополнительные поля карточки товара: размер, объём, материал, цвет, память и другие."
        hint={
          <p>
            Характеристики подстраивают карточку товара под нишу: размер и материал у обуви, память у телефонов.
            Характеристику можно сделать общей для всех товаров или только для нужных категорий.
          </p>
        }
        action={
          <Button onClick={openCreateDialog}>
            <Plus />
            Добавить поле
          </Button>
        }
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
            <div>
              <CardTitle>Список полей</CardTitle>
              <CardDescription>Всего полей: {fields.length}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-hidden rounded-lg border">
            <div className="overflow-x-auto">
              {/*
                The table always fits its card. Narrower windows drop columns and repeat them under the name:
                below md everything but the name and the actions, below lg the categories,
                below 1400 px the unit (it joins the type) and the order (the rows are sorted by it).
              */}
              <table className="w-full border-collapse bg-white text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-3 font-medium min-[1400px]:px-4">Название</th>
                    <th className="hidden px-3 py-3 font-medium md:table-cell min-[1400px]:px-4">Тип</th>
                    <th className="hidden px-3 py-3 font-medium lg:table-cell min-[1400px]:px-4">Категории</th>
                    <th className="hidden px-4 py-3 font-medium min-[1400px]:table-cell">Единица</th>
                    <th className="hidden px-3 py-3 font-medium md:table-cell min-[1400px]:px-4">Обязательное</th>
                    <th className="hidden whitespace-nowrap px-3 py-3 font-medium md:table-cell min-[1400px]:px-4">В API</th>
                    <th className="hidden px-4 py-3 font-medium min-[1400px]:table-cell">Порядок</th>
                    <th className="px-3 py-3 text-right font-medium min-[1400px]:px-4">
                      <span className="sr-only md:not-sr-only">Действия</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td className="px-4 py-8 text-center text-muted-foreground" colSpan={8}>
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="size-4 animate-spin" />
                          Загрузка пользовательских полей
                        </span>
                      </td>
                    </tr>
                  ) : null}
                  {!isLoading && sortedFields.length === 0 ? (
                    <tr>
                      <td className="px-4 py-10 text-center text-muted-foreground" colSpan={8}>
                        Поля пока не добавлены
                      </td>
                    </tr>
                  ) : null}
                  {!isLoading
                    ? sortedFields.map((field) => {
                        const typeText = fieldTypeLabels[field.field_type];
                        const categoriesText = field.category_ids.length === 0 ? "Все товары" : fieldCategoriesText(field);

                        return (
                          <tr key={field.id} className="border-t hover:bg-slate-50/70">
                            <td className="px-3 py-3 min-[1400px]:px-4">
                              <div className="flex items-center gap-3">
                                <div
                                  className="hidden size-9 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground lg:flex"
                                  title="Пользовательское поле"
                                >
                                  <Braces className="size-4" />
                                </div>
                                <div className="min-w-0">
                                  <div className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{field.name}</div>
                                  <div className="truncate font-mono text-xs text-muted-foreground" title="Технический ключ поля">
                                    {field.key}
                                  </div>
                                  {/* What the hidden columns say, for a phone. */}
                                  <div className="mt-1 space-y-0.5 text-xs text-muted-foreground md:hidden">
                                    <div className="line-clamp-2">
                                      {typeText}
                                      {field.unit ? `, ${field.unit}` : ""} · {categoriesText}
                                    </div>
                                    <div>
                                      Обязательное: {field.is_required ? "да" : "нет"} · В API:{" "}
                                      {field.is_visible_in_api ? "да" : "нет"}
                                    </div>
                                  </div>
                                  <div className="mt-0.5 hidden text-xs text-muted-foreground md:block lg:hidden">
                                    <div className="line-clamp-2">{categoriesText}</div>
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="hidden px-3 py-3 md:table-cell min-[1400px]:px-4">
                              {typeText}
                              {field.unit ? <span className="text-muted-foreground min-[1400px]:hidden">, {field.unit}</span> : null}
                            </td>
                            <td className="hidden max-w-56 px-3 py-3 lg:table-cell min-[1400px]:px-4">
                              {field.category_ids.length === 0 ? (
                                <Badge className="bg-slate-100 text-slate-700">Все товары</Badge>
                              ) : (
                                <span className="line-clamp-2" title={categoriesText}>
                                  {categoriesText}
                                </span>
                              )}
                            </td>
                            <td className="hidden px-4 py-3 text-muted-foreground min-[1400px]:table-cell">{field.unit || "—"}</td>
                            <td className="hidden px-3 py-3 md:table-cell min-[1400px]:px-4">
                              {boolBadge(field.is_required, "Да", "Нет", "Обязательное поле")}
                            </td>
                            <td className="hidden px-3 py-3 md:table-cell min-[1400px]:px-4">
                              {boolBadge(field.is_visible_in_api, "Да", "Нет", "Доступно боту/API")}
                            </td>
                            <td className="hidden px-4 py-3 min-[1400px]:table-cell">{field.sort_order}</td>
                            <td className="py-3 pl-1 pr-2 md:px-3 min-[1400px]:px-4">
                              {/* A phone keeps «изменить» and «⋯»: the switches and «удалить» are in the menu, with words. */}
                              <div className="flex justify-end gap-1 [&_button]:size-9 min-[1400px]:[&_button]:size-10">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="hidden md:inline-flex"
                                  aria-label="Переключить API"
                                  title="Доступно боту/API"
                                  onClick={() => void toggleShowInApi(field)}
                                >
                                  <Eye />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="hidden md:inline-flex"
                                  aria-label="Переключить обязательность"
                                  title="Обязательное поле"
                                  onClick={() => void toggleRequired(field)}
                                >
                                  <ShieldCheck />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label="Редактировать"
                                  title="Редактировать"
                                  onClick={() => openEditDialog(field)}
                                >
                                  <Edit3 />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="hidden md:inline-flex"
                                  aria-label="Удалить"
                                  title="Удалить"
                                  onClick={() => void deleteField(field.id)}
                                >
                                  <Trash2 />
                                </Button>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="md:hidden"
                                      aria-label={`Ещё действия с «${field.name}»`}
                                    >
                                      <MoreHorizontal />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent>
                                    <DropdownMenuItem onSelect={() => void toggleShowInApi(field)}>
                                      {field.is_visible_in_api ? <EyeOff /> : <Eye />}
                                      {field.is_visible_in_api ? "Не показывать в API" : "Показывать в API"}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => void toggleRequired(field)}>
                                      {field.is_required ? <ShieldOff /> : <ShieldCheck />}
                                      {field.is_required ? "Сделать необязательным" : "Сделать обязательным"}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem destructive onSelect={() => void deleteField(field.id)}>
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
          </div>
        </CardContent>
      </Card>

      {isDialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-3 sm:p-4">
          {/* The title and the buttons stay in place, the fields scroll between them. dvh: on a phone the
              address bar and the keyboard shrink the visible area. */}
          <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col rounded-lg border bg-white shadow-soft sm:max-h-[90dvh]">
            <div className="flex items-start justify-between gap-4 border-b p-4 sm:p-5">
              <div>
                <h2 className="text-lg font-semibold">{isEditing ? "Редактировать поле" : "Добавить поле"}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Поля появятся в карточке товара и могут отдаваться через read-only API.
                </p>
              </div>
              <Button variant="ghost" size="icon" aria-label="Закрыть" onClick={closeDialog}>
                <X />
              </Button>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-x-3 gap-y-4 overflow-y-auto p-4 sm:gap-4 sm:p-5">
              <div className="col-span-2 space-y-2">
                <label className="text-sm font-medium" htmlFor="field-name">
                  Название поля
                </label>
                <Input
                  id="field-name"
                  value={form.name}
                  placeholder="Например: Вес"
                  onChange={(event) => updateForm("name", event.target.value)}
                />
                {errors.name ? <p className="text-xs text-red-600">{errors.name}</p> : null}
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="field-key">
                  Технический ключ
                </label>
                <Input
                  id="field-key"
                  value={form.key}
                  placeholder="weight"
                  onChange={(event) => updateForm("key", event.target.value)}
                />
                {errors.key ? <p className="text-xs text-red-600">{errors.key}</p> : null}
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="field-type">
                  Тип поля
                </label>
                <select
                  id="field-type"
                  className={selectClass}
                  disabled={isSaving}
                  value={form.type}
                  onChange={(event) => updateForm("type", event.target.value as CustomFieldType)}
                >
                  <option value="text">Текст</option>
                  <option value="number">Число</option>
                  <option value="select">Список</option>
                  <option value="boolean">Да / Нет</option>
                </select>
                {errors.type ? <p className="text-xs text-red-600">{errors.type}</p> : null}
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="field-unit">
                  Единица измерения
                </label>
                <Input
                  id="field-unit"
                  value={form.unit}
                  placeholder="г"
                  onChange={(event) => updateForm("unit", event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="field-order">
                  Порядок
                </label>
                <Input
                  id="field-order"
                  value={form.order}
                  placeholder="1"
                  onChange={(event) => updateForm("order", event.target.value)}
                />
                {errors.order ? <p className="text-xs text-red-600">{errors.order}</p> : null}
              </div>
              {form.type === "select" ? (
                <div className="col-span-2 space-y-2">
                  <label className="text-sm font-medium" htmlFor="field-options">
                    Варианты списка
                  </label>
                  <textarea
                    id="field-options"
                    className="min-h-28 w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={form.optionsText}
                    placeholder={"Белый\nЧерный\nЗолотой"}
                    onChange={(event) => updateForm("optionsText", event.target.value)}
                  />
                  {errors.optionsText ? <p className="text-xs text-red-600">{errors.optionsText}</p> : null}
                </div>
              ) : null}
              <label className="col-span-2 flex cursor-pointer items-center justify-between gap-4 rounded-lg border bg-slate-50 p-3 sm:p-4 md:col-span-1">
                <span>
                  <span className="block text-sm font-medium">Обязательное</span>
                  <span className="mt-1 block text-sm text-muted-foreground">Поле нужно заполнить в товаре</span>
                </span>
                <Switch checked={form.required} onCheckedChange={(checked) => updateForm("required", checked)} />
              </label>
              <label className="col-span-2 flex cursor-pointer items-center justify-between gap-4 rounded-lg border bg-slate-50 p-3 sm:p-4 md:col-span-1">
                <span>
                  <span className="block text-sm font-medium">Показывать в API</span>
                  <span className="mt-1 block text-sm text-muted-foreground">Передавать поле внешнему AI-боту</span>
                </span>
                <Switch checked={form.showInApi} onCheckedChange={(checked) => updateForm("showInApi", checked)} />
              </label>
              <div className="col-span-2 space-y-3">
                <div>
                  <span className="block text-sm font-medium">Для каких товаров</span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    Например, «Объём памяти» — только для телефонов. Подкатегории получают характеристику вместе с
                    родительской категорией.
                  </span>
                </div>
                {/* Full width on a phone: on a 360-px screen the two labels do not fit side by side unless one wraps. */}
                <div className="flex rounded-md border bg-slate-50 p-0.5 sm:inline-flex" role="group" aria-label="Для каких товаров">
                  {[
                    { value: true, label: "Для всех товаров" },
                    { value: false, label: "Только для категорий" },
                  ].map((choice) => (
                    <button
                      key={String(choice.value)}
                      type="button"
                      aria-pressed={form.forAllCategories === choice.value}
                      onClick={() => updateForm("forAllCategories", choice.value)}
                      className={cn(
                        "flex-auto rounded px-2 py-1.5 text-sm leading-tight text-muted-foreground transition-colors sm:px-3",
                        form.forAllCategories === choice.value && "bg-white font-medium text-foreground shadow-sm",
                      )}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
                {!form.forAllCategories ? (
                  categoryRows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Категорий пока нет.</p>
                  ) : (
                    <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border p-2">
                      {categoryRows.map((row) => {
                        const checked = form.categoryIds.includes(row.id);
                        // A subcategory of a chosen category gets the characteristic anyway.
                        const parentChosen = [...categoryWithAncestors(categories, row.parent_id)].some((id) =>
                          form.categoryIds.includes(id),
                        );
                        return (
                          <label
                            key={row.id}
                            className={cn(
                              "flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm hover:bg-slate-50 sm:py-1.5",
                              parentChosen && !checked && "cursor-default text-muted-foreground",
                            )}
                            style={{ paddingLeft: 8 + row.depth * 20 }}
                          >
                            <input
                              type="checkbox"
                              className="size-4 accent-primary"
                              checked={checked || parentChosen}
                              disabled={parentChosen && !checked}
                              onChange={(event) => toggleCategory(row.id, event.target.checked)}
                            />
                            {row.name}
                            {parentChosen && !checked ? <span className="text-xs">— входит в родительскую</span> : null}
                          </label>
                        );
                      })}
                    </div>
                  )
                ) : null}
                {errors.categoryIds ? <p className="text-xs text-red-600">{errors.categoryIds}</p> : null}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t p-4 sm:p-5">
              <Button variant="outline" onClick={closeDialog} disabled={isSaving}>
                Отмена
              </Button>
              <Button onClick={() => void saveField()} disabled={isSaving}>
                {isSaving ? <Loader2 className="animate-spin" /> : null}
                {isEditing ? "Сохранить" : "Добавить"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
