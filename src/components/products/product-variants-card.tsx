"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus, RotateCcw, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  MAX_OPTION_VALUE_LENGTH,
  MAX_VARIANT_AXES,
  MAX_VARIANTS,
  barcodeProblem,
  cleanBarcode,
  combineVariantValues,
  formatQuantity,
  parseQuantity,
  variantLabel,
  variantOptionsKey,
  variantSkuSuffix,
  type ProductVariantsInput,
} from "@/modules/catalog/variant-helpers";
import type { CustomField, ProductVariant, VariantOptions } from "@/types/database";

// ---------------------------------------------------------------------------
// State: the rows are every combination of the chosen values, minus the ones the user removed.
// What the user typed for a row (SKU, barcode, price, stock) is kept by the row's options.
// ---------------------------------------------------------------------------

export type VariantRowData = {
  id: string | null;
  sku: string;
  /** Empty: the shop's own EAN-13 is given on save (a new one when an existing code is cleared). */
  barcode: string;
  price: string;
  stock: string;
  isActive: boolean;
};

export type VariantsState = {
  enabled: boolean;
  /** Characteristic ids in display order. */
  axes: string[];
  /** Chosen values per characteristic. */
  values: Record<string, string[]>;
  /** Row data by variantOptionsKey(options). */
  data: Record<string, VariantRowData>;
  /** variantOptionsKey of combinations the user removed. */
  excluded: string[];
};

type VariantRow = { key: string; options: VariantOptions; data: VariantRowData };

const EMPTY_ROW: VariantRowData = { id: null, sku: "", barcode: "", price: "", stock: "0", isActive: true };

function fieldOptions(field: CustomField | undefined): string[] {
  return field && Array.isArray(field.options)
    ? field.options.filter((item): item is string => typeof item === "string")
    : [];
}

function optionsFromKey(key: string): VariantOptions {
  return Object.fromEntries(JSON.parse(key) as Array<[string, string]>);
}

export function emptyVariantsState(): VariantsState {
  return { enabled: false, axes: [], values: {}, data: {}, excluded: [] };
}

/** State for a saved product: a single variant without options means "no variants". */
export function variantsStateFromProduct(variants: ProductVariant[], fields: CustomField[]): VariantsState {
  const withOptions = variants.filter((variant) => Object.keys(variant.options).length > 0);
  if (withOptions.length === 0) return emptyVariantsState();

  const order = new Map(fields.map((field, index) => [field.id, index]));
  const axes = [...new Set(withOptions.flatMap((variant) => Object.keys(variant.options)))].sort(
    (a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999),
  );
  const values: Record<string, string[]> = {};
  for (const axis of axes) {
    const listed = fieldOptions(fields.find((field) => field.id === axis));
    const used = [...new Set(withOptions.map((variant) => variant.options[axis]).filter(Boolean))];
    values[axis] = [...listed.filter((value) => used.includes(value)), ...used.filter((value) => !listed.includes(value))];
  }

  const data: Record<string, VariantRowData> = {};
  for (const variant of withOptions) {
    data[variantOptionsKey(variant.options)] = {
      id: variant.id,
      sku: variant.sku,
      barcode: variant.barcode,
      price: variant.price === null ? "" : String(variant.price),
      stock: String(variant.stock),
      isActive: variant.is_active,
    };
  }
  const excluded = combineVariantValues(axes.map((id) => ({ id, values: values[id] })))
    .map(variantOptionsKey)
    .filter((key) => !(key in data));
  return { enabled: true, axes, values, data, excluded };
}

export function variantRows(state: VariantsState): VariantRow[] {
  if (!state.enabled || state.axes.length === 0) return [];
  if (state.axes.some((axis) => (state.values[axis] ?? []).length === 0)) return [];
  const excluded = new Set(state.excluded);
  return combineVariantValues(state.axes.map((id) => ({ id, values: state.values[id] ?? [] })))
    .map((options) => ({ key: variantOptionsKey(options), options }))
    .filter((row) => !excluded.has(row.key))
    .map((row) => ({ ...row, data: state.data[row.key] ?? EMPTY_ROW }));
}

/** What saveProduct() receives; null for a product without variants. */
export function variantsPayload(state: VariantsState): ProductVariantsInput | null {
  if (!state.enabled) return null;
  return {
    axes: state.axes,
    rows: variantRows(state).map((row) => ({
      id: row.data.id,
      options: row.options,
      sku: row.data.sku,
      barcode: cleanBarcode(row.data.barcode),
      price: row.data.price,
      stock: row.data.stock,
      isActive: row.data.isActive,
    })),
  };
}

/** A message when the variants block can't be saved as it is, otherwise null. */
export function variantsProblem(state: VariantsState, fields: CustomField[]): string | null {
  if (!state.enabled) return null;
  if (state.axes.length === 0) return "Выберите, чем различаются варианты (например, «Размер», «Цвет», «Объём», «Память»), или выключите варианты.";
  const empty = state.axes.find((axis) => (state.values[axis] ?? []).length === 0);
  if (empty) return `Выберите значения «${fields.find((field) => field.id === empty)?.name ?? "характеристики"}».`;
  const rows = variantRows(state);
  if (rows.length === 0) return "Все варианты удалены: верните их или выключите варианты.";
  if (rows.length > MAX_VARIANTS) return `Слишком много вариантов: ${rows.length}. Можно не больше ${MAX_VARIANTS}.`;
  const badStock = rows.find((row) => parseQuantity(row.data.stock) === null);
  if (badStock) return `Проверьте остаток варианта «${variantLabel(badStock.options, state.axes)}».`;
  const seen = new Map<string, VariantRow>();
  for (const row of rows) {
    const code = cleanBarcode(row.data.barcode);
    const problem = barcodeProblem(code);
    if (problem) return `Вариант «${variantLabel(row.options, state.axes)}»: ${problem}`;
    if (!code) continue;
    const other = seen.get(code);
    if (other) {
      return `Штрих-код ${code} указан у вариантов «${variantLabel(other.options, state.axes)}» и «${variantLabel(row.options, state.axes)}».`;
    }
    seen.set(code, row);
  }
  return null;
}

/**
 * Stock of a row: a saved variant has what the warehouse says now (`live`, by variant id),
 * a new one — the initial stock typed for it.
 */
export function variantRowStock(data: VariantRowData, live?: Record<string, number>): number {
  if (data.id && live && data.id in live) return live[data.id];
  return parseQuantity(data.stock) ?? 0;
}

export function variantsTotalStock(state: VariantsState, live?: Record<string, number>): number {
  const total = variantRows(state).reduce((sum, row) => sum + variantRowStock(row.data, live), 0);
  return Math.round(total * 1000) / 1000;
}

function rowsWithStock(rows: VariantRow[], axes: string[], live?: Record<string, number>) {
  return rows
    .filter((row) => variantRowStock(row.data, live) > 0)
    .map((row) => `${variantLabel(row.options, axes)} — ${formatQuantity(variantRowStock(row.data, live))}`);
}

function confirmLoss(lines: string[], question: string) {
  if (lines.length === 0) return true;
  const shown = lines.slice(0, 8).join("\n");
  const more = lines.length > 8 ? `\nи ещё ${lines.length - 8}` : "";
  return window.confirm(`${question}\nОстаток есть у:\n${shown}${more}`);
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export function ProductVariantsCard({
  fields,
  state,
  onChange,
  onTurnOff,
  baseSku,
  variantSkuMode,
  basePrice,
  simpleStock,
  canAddValues,
  liveStock,
  canSetInitialStock,
  disabled,
  className,
}: {
  fields: CustomField[];
  state: VariantsState;
  onChange: (next: VariantsState) => void;
  /** Variants switched off: the product keeps the total stock. */
  onTurnOff: (totalStock: number) => void;
  /** The product SKU, or the one a new product will get. */
  baseSku: string;
  /** Empty variant SKUs end with the values (…-38) or with a number (…-1). */
  variantSkuMode: "values" | "number";
  basePrice: string;
  /** Stock of the product before it got variants, to remind the user to spread it. */
  simpleStock: string;
  canAddValues: boolean;
  /** Stock of saved variants now, by variant id (it changes only by warehouse documents). */
  liveStock?: Record<string, number>;
  /** May type the initial stock of new variants (posted as «Оприходование» on the main point). */
  canSetInitialStock: boolean;
  disabled?: boolean;
  /** Extra classes of the card, e.g. no border inside the product card's tab. */
  className?: string;
}) {
  const [newValues, setNewValues] = useState<Record<string, string>>({});
  const selectFields = fields.filter((field) => field.field_type === "select");
  const fieldById = new Map(fields.map((field) => [field.id, field]));
  const rows = variantRows(state);
  const total = variantsTotalStock(state, liveStock);
  const freeFields = selectFields.filter((field) => !state.axes.includes(field.id));
  const pendingAxis = state.axes.find((axis) => (state.values[axis] ?? []).length === 0);
  const leftoverStock = parseQuantity(simpleStock) ?? 0;
  // A saved product with stock gets variants: its stock (and history) goes to the first one.
  const stockMovesToFirst = leftoverStock > 0 && rows.length > 0 && Object.values(state.data).every((row) => !row.id);

  function turnOn() {
    onChange({ ...state, enabled: true });
  }

  function turnOff() {
    const lost = rowsWithStock(rows, state.axes, liveStock);
    if (lost.length > 0 && !confirmLoss(lost, `Убрать варианты? У товара останется общий остаток ${formatQuantity(total)}.`)) return;
    onChange(emptyVariantsState());
    onTurnOff(total);
  }

  function addAxis(fieldId: string) {
    if (!fieldId || state.axes.includes(fieldId) || state.axes.length >= MAX_VARIANT_AXES) return;
    onChange({ ...state, axes: [...state.axes, fieldId], values: { ...state.values, [fieldId]: [] } });
  }

  function removeAxis(fieldId: string) {
    const axes = state.axes.filter((axis) => axis !== fieldId);
    const values = { ...state.values };
    delete values[fieldId];
    // Rows that become the same once the characteristic is gone: the first one stays.
    const data: Record<string, VariantRowData> = {};
    const lost: VariantRow[] = [];
    for (const row of rows) {
      const options = { ...row.options };
      delete options[fieldId];
      const key = variantOptionsKey(options);
      if (key in data) lost.push(row);
      else data[key] = row.data;
    }
    const name = fieldById.get(fieldId)?.name ?? "характеристику";
    if (!confirmLoss(rowsWithStock(lost, state.axes), `Убрать «${name}»? Совпадающие варианты объединятся, останется первый.`)) {
      return;
    }
    const excluded =
      axes.length === 0
        ? []
        : combineVariantValues(axes.map((id) => ({ id, values: values[id] ?? [] })))
            .map(variantOptionsKey)
            .filter((key) => !(key in data));
    onChange({ ...state, axes, values, data, excluded });
  }

  function addValue(axis: string, rawValue: string) {
    const value = rawValue.trim().slice(0, MAX_OPTION_VALUE_LENGTH);
    const current = state.values[axis] ?? [];
    if (!value || current.includes(value)) return;

    let { data, excluded } = state;
    if (current.length === 0) {
      // First value of a characteristic added to existing variants: they all get this value.
      const extend = (key: string) => variantOptionsKey({ ...optionsFromKey(key), [axis]: value });
      data = Object.fromEntries(
        Object.entries(state.data).map(([key, row]) => [axis in optionsFromKey(key) ? key : extend(key), row]),
      );
      excluded = state.excluded.map((key) => (axis in optionsFromKey(key) ? key : extend(key)));
    }
    const listed = fieldOptions(fieldById.get(axis));
    // Keep the characteristic's own order; values typed here go to the end.
    const next = [...current, value].sort((a, b) => {
      const ia = listed.indexOf(a);
      const ib = listed.indexOf(b);
      return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
    });
    onChange({ ...state, values: { ...state.values, [axis]: next }, data, excluded });
  }

  function removeValue(axis: string, value: string) {
    const gone = rows.filter((row) => row.options[axis] === value);
    if (!confirmLoss(rowsWithStock(gone, state.axes), `Убрать «${value}»? Эти варианты будут удалены.`)) return;
    onChange({ ...state, values: { ...state.values, [axis]: (state.values[axis] ?? []).filter((item) => item !== value) } });
  }

  function toggleValue(axis: string, value: string) {
    if ((state.values[axis] ?? []).includes(value)) removeValue(axis, value);
    else addValue(axis, value);
  }

  function submitNewValue(axis: string) {
    addValue(axis, newValues[axis] ?? "");
    setNewValues((current) => ({ ...current, [axis]: "" }));
  }

  function removeRow(row: VariantRow) {
    onChange({ ...state, excluded: [...state.excluded, row.key] });
  }

  function restoreRows() {
    onChange({ ...state, excluded: [] });
  }

  function updateRow(row: VariantRow, patch: Partial<VariantRowData>) {
    onChange({ ...state, data: { ...state.data, [row.key]: { ...row.data, ...patch } } });
  }

  // What an empty SKU will become, the way the server fills it (prepareVariantSkus).
  const autoSkus = new Map<string, string>();
  const skuBase = baseSku.trim().toUpperCase() || "АРТИКУЛ";
  const typedSkus = new Set(rows.map((row) => row.data.sku.trim().toUpperCase()).filter(Boolean));
  let nextNumber = 1;
  rows.forEach((row, index) => {
    if (row.data.sku.trim()) return;
    if (variantSkuMode === "number") {
      while (typedSkus.has(`${skuBase}-${nextNumber}`)) nextNumber += 1;
      typedSkus.add(`${skuBase}-${nextNumber}`);
      autoSkus.set(row.key, `${skuBase}-${nextNumber}`);
    } else {
      autoSkus.set(row.key, `${skuBase}-${variantSkuSuffix(row.options, state.axes) || index + 1}`);
    }
  });

  const hiddenCount = state.enabled
    ? combineVariantValues(state.axes.map((id) => ({ id, values: state.values[id] ?? [] }))).filter((options) =>
        state.excluded.includes(variantOptionsKey(options)),
      ).length
    : 0;

  return (
    <Card className={className}>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Варианты товара</CardTitle>
          <CardDescription>
            Если товар бывает разным — по размеру, цвету, объёму, памяти, весу — у каждого варианта свой артикул,
            штрих-код, цена и остаток.
          </CardDescription>
        </div>
        <Switch
          aria-label="У товара есть варианты"
          checked={state.enabled}
          disabled={disabled}
          onCheckedChange={(checked) => (checked ? turnOn() : turnOff())}
        />
      </CardHeader>

      {state.enabled ? (
        <CardContent className="space-y-4">
          {selectFields.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              Нужна характеристика со списком значений, например «Размер», «Цвет», «Объём» или «Память».{" "}
              <Link className="font-medium underline underline-offset-2" href="/dashboard/custom-fields">
                Создать характеристику
              </Link>
            </div>
          ) : null}

          {state.axes.map((axis) => {
            const field = fieldById.get(axis);
            const listed = fieldOptions(field);
            const chosen = state.values[axis] ?? [];
            const shown = [...listed, ...chosen.filter((value) => !listed.includes(value))];
            return (
              <div key={axis} className="rounded-lg border bg-slate-50/60 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{field?.name ?? "Характеристика"}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Убрать «${field?.name ?? ""}» из вариантов`}
                    onClick={() => removeAxis(axis)}
                  >
                    <X />
                  </Button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {shown.map((value) => {
                    const isChosen = chosen.includes(value);
                    const isNew = !listed.includes(value);
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={isChosen}
                        title={isNew ? "Новое значение: добавится в характеристику при сохранении" : undefined}
                        className={cn(
                          "h-8 rounded-md border px-2.5 text-sm transition-colors",
                          isChosen
                            ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
                            : "bg-white text-foreground hover:bg-slate-100",
                          isNew && "border-dashed",
                        )}
                        onClick={() => toggleValue(axis, value)}
                      >
                        {value}
                      </button>
                    );
                  })}
                  {canAddValues ? (
                    <form
                      className="flex items-center gap-1"
                      onSubmit={(event) => {
                        event.preventDefault();
                        submitNewValue(axis);
                      }}
                    >
                      <Input
                        className="h-8 w-40"
                        value={newValues[axis] ?? ""}
                        maxLength={MAX_OPTION_VALUE_LENGTH}
                        placeholder="Новое значение"
                        aria-label={`Новое значение «${field?.name ?? ""}»`}
                        onChange={(event) => setNewValues((current) => ({ ...current, [axis]: event.target.value }))}
                      />
                      <Button type="submit" variant="outline" size="icon" className="size-8" aria-label="Добавить значение">
                        <Plus />
                      </Button>
                    </form>
                  ) : null}
                  {!canAddValues && listed.length === 0 ? (
                    <span className="text-sm text-muted-foreground">
                      В списке нет значений — их добавляет владелец или администратор.
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}

          {freeFields.length > 0 && state.axes.length < MAX_VARIANT_AXES ? (
            <select
              className={cn(selectClassName, "w-full sm:w-auto sm:min-w-64")}
              value=""
              disabled={disabled}
              aria-label="Добавить характеристику для вариантов"
              onChange={(event) => addAxis(event.target.value)}
            >
              <option value="">
                {state.axes.length === 0 ? "Чем различаются варианты?" : "+ Ещё характеристика"}
              </option>
              {freeFields.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.name}
                </option>
              ))}
            </select>
          ) : null}

          {pendingAxis ? (
            <p className="text-sm text-muted-foreground">
              Выберите значения «{fieldById.get(pendingAxis)?.name}»
              {Object.keys(state.data).length > 0 && state.axes.length > 1
                ? ": первое выбранное значение получат уже созданные варианты."
                : "."}
            </p>
          ) : null}

          {stockMovesToFirst ? (
            <p className="rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-800">
              Сейчас у товара остаток {formatQuantity(leftoverStock)} шт. При сохранении он перейдёт к первому варианту
              {rows[0] ? ` («${variantLabel(rows[0].options, state.axes)}»)` : ""} — потом разнесите его по вариантам
              инвентаризацией на вкладке «Склад» или в «Документах».
            </p>
          ) : null}

          {rows.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border">
              {/* Six columns of inputs cannot fit a phone: there each variant is a block —
                  the name with the switch, then the codes, then price and stock side by side. */}
              <table className="w-full border-collapse text-sm max-sm:block sm:min-w-[560px]">
                <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground max-sm:hidden">
                  <tr>
                    <th className="px-3 py-2 font-medium">Вариант</th>
                    <th className="px-3 py-2 font-medium">Артикул и штрих-код</th>
                    <th className="w-24 px-2 py-2 font-medium">Цена</th>
                    <th className="w-20 px-2 py-2 font-medium">Остаток</th>
                    <th className="w-20 px-2 py-2 text-center font-medium">В продаже</th>
                    <th className="w-12 px-2 py-2">
                      <span className="sr-only">Удалить</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="max-sm:block">
                  {rows.map((row) => {
                    const label = variantLabel(row.options, state.axes);
                    const autoSku = autoSkus.get(row.key) ?? "";
                    const stockInvalid = !row.data.id && parseQuantity(row.data.stock) === null;
                    const barcodeInvalid = barcodeProblem(cleanBarcode(row.data.barcode)) !== null;
                    return (
                      <tr
                        key={row.key}
                        className={cn(
                          "border-t max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-2 max-sm:p-3 max-sm:first:border-t-0",
                          !row.data.isActive && "bg-slate-50 text-muted-foreground",
                        )}
                      >
                        <td className="px-3 py-1.5 font-medium max-sm:min-w-0 max-sm:flex-1 max-sm:p-0">{label}</td>
                        <td className="space-y-1 px-3 py-1.5 max-sm:order-1 max-sm:w-full max-sm:p-0">
                          <Input
                            className="h-8 font-mono text-xs max-sm:h-9"
                            value={row.data.sku}
                            placeholder={autoSku}
                            aria-label={`Артикул варианта ${label}`}
                            onChange={(event) => updateRow(row, { sku: event.target.value })}
                          />
                          <Input
                            className={cn(
                              "h-7 font-mono text-xs text-muted-foreground max-sm:h-9",
                              barcodeInvalid && "border-red-300 text-red-700 focus-visible:ring-red-300",
                            )}
                            inputMode="numeric"
                            value={row.data.barcode}
                            placeholder="Штрих-код: присвоится сам"
                            aria-label={`Штрих-код варианта ${label}`}
                            onChange={(event) => updateRow(row, { barcode: event.target.value })}
                          />
                        </td>
                        <td className="px-2 py-1.5 max-sm:order-2 max-sm:min-w-0 max-sm:flex-1 max-sm:p-0">
                          <span className="mb-1 block text-xs text-muted-foreground sm:hidden">Цена</span>
                          <Input
                            className="h-8 max-sm:h-9"
                            inputMode="decimal"
                            value={row.data.price}
                            placeholder={basePrice || "0"}
                            aria-label={`Цена варианта ${label}`}
                            onChange={(event) => updateRow(row, { price: event.target.value })}
                          />
                        </td>
                        <td className="px-2 py-1.5 max-sm:order-2 max-sm:min-w-0 max-sm:flex-1 max-sm:p-0">
                          <span className="mb-1 block text-xs text-muted-foreground sm:hidden">
                            {row.data.id ? "Остаток" : "Начальный остаток"}
                          </span>
                          {row.data.id ? (
                            <span
                              className="block px-1 text-right tabular-nums max-sm:flex max-sm:h-9 max-sm:items-center max-sm:font-medium"
                              title="Меняется документами склада"
                            >
                              {formatQuantity(variantRowStock(row.data, liveStock))}
                            </span>
                          ) : canSetInitialStock && !stockMovesToFirst ? (
                            <Input
                              className={cn("h-8 max-sm:h-9", stockInvalid && "border-red-300 focus-visible:ring-red-300")}
                              inputMode="decimal"
                              value={row.data.stock}
                              placeholder="0"
                              title="Начальный остаток: оприходуется на основную точку"
                              aria-label={`Начальный остаток варианта ${label}`}
                              onChange={(event) => updateRow(row, { stock: event.target.value })}
                            />
                          ) : (
                            <span className="block px-1 text-right text-muted-foreground max-sm:flex max-sm:h-9 max-sm:items-center">
                              —
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-center max-sm:flex max-sm:items-center max-sm:gap-2 max-sm:p-0">
                          <span className="text-xs text-muted-foreground sm:hidden">В продаже</span>
                          <Switch
                            checked={row.data.isActive}
                            aria-label={`Вариант ${label} продаётся`}
                            onCheckedChange={(checked) => updateRow(row, { isActive: checked })}
                          />
                        </td>
                        <td className="px-2 py-1.5 max-sm:p-0">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8 text-muted-foreground hover:text-red-600 max-sm:size-9"
                            aria-label={`Удалить вариант ${label}`}
                            onClick={() => removeRow(row)}
                          >
                            <Trash2 />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="border-t bg-slate-50/60 text-sm max-sm:block">
                  <tr className="max-sm:flex max-sm:items-start max-sm:gap-3 max-sm:px-3 max-sm:py-2">
                    <td className="px-3 py-2 text-muted-foreground max-sm:min-w-0 max-sm:flex-1 max-sm:p-0" colSpan={3}>
                      Вариантов: {rows.length}. Пустые артикул и штрих-код заполнятся сами, пустая цена — цена
                      товара.
                    </td>
                    <td className="px-2 py-2 font-medium tabular-nums max-sm:whitespace-nowrap max-sm:p-0">
                      <span className="font-normal text-muted-foreground sm:hidden">Всего: </span>
                      {formatQuantity(total)}
                    </td>
                    <td className="max-sm:hidden" colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : null}

          {hiddenCount > 0 ? (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={restoreRows}>
              <RotateCcw />
              Вернуть удалённые сочетания ({hiddenCount})
            </Button>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}
