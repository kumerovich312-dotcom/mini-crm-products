// Files of the product import and export in the browser: reading Excel/CSV, writing Excel, the
// template, the export rows and the file of rows with errors. One set of column titles
// (import-columns.ts), so an exported file goes back in as it is.

import ExcelJS from "exceljs";
import { parse as parseCsv } from "papaparse";

import {
  IMPORT_COLUMNS,
  PRODUCT_STATUS_LABELS,
  normalizeHeader,
} from "@/modules/catalog/import-columns";
import type { CustomField, Product, ProductCustomValue } from "@/types/database";

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fileDate() {
  return new Date().toISOString().slice(0, 10);
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toLocaleDateString("ru-RU");
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((item: { text?: unknown }) => (typeof item?.text === "string" ? item.text : "")).join("").trim();
    }
    if ("text" in value) return cellText(value.text);
    if ("result" in value) return cellText(value.result);
    if ("error" in value) return "";
    return "";
  }
  return String(value).trim();
}

/** CSV from Excel in Russian Windows is often in Windows-1251: decode it when the text is not UTF-8. */
async function readCsvText(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

/** Rows of the first sheet (Excel) or of the CSV, each a list of cell texts. */
export async function readTableFile(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) {
    const result = parseCsv<string[]>(await readCsvText(file), { skipEmptyLines: "greedy" });
    if (result.errors.length > 0 && result.data.length === 0) throw new Error(result.errors[0]?.message ?? "CSV parse error.");
    return result.data.map((row) => row.map((cell) => cellText(cell)));
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets.find((item) => item.state === "visible") ?? workbook.worksheets[0];
  if (!sheet) return [];
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    rows[rowNumber - 1] = values.map(cellText);
  });
  // Rows eachRow skipped (never written) stay empty, so row numbers match Excel's.
  return Array.from(rows, (row) => row ?? []);
}

export type SheetData = {
  name: string;
  rows: Array<Array<string | number>>;
  /** Column widths in characters. */
  widths?: number[];
};

/** An .xlsx with a bold, frozen title row on each sheet. */
export async function writeWorkbook(sheets: SheetData[]): Promise<Blob> {
  const workbook = new ExcelJS.Workbook();
  for (const sheetData of sheets) {
    const sheet = workbook.addWorksheet(sheetData.name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheetData.rows.forEach((row) => sheet.addRow(row));
    sheet.getRow(1).font = { bold: true };
    sheetData.widths?.forEach((width, index) => {
      sheet.getColumn(index + 1).width = width;
    });
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// ---------------------------------------------------------------------------
// Export and template columns
// ---------------------------------------------------------------------------

const PRODUCT_TITLES = new Set(IMPORT_COLUMNS.flatMap((column) => [column.label, ...column.aliases].map(normalizeHeader)));

export function sortedFields(fields: CustomField[]) {
  return [...fields].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ru"));
}

/** Column title of a characteristic: its name, or "Характеристика: Цена" when the name is a product column's. */
export function fieldColumnTitle(field: CustomField) {
  return PRODUCT_TITLES.has(normalizeHeader(field.name)) ? `Характеристика: ${field.name}` : field.name;
}

/** Read-only columns at the end of the export: the import doesn't know them and leaves them out. */
const EXPORT_INFO_COLUMNS = ["Фото (ссылка)", "Фото и видео, шт", "Создан", "Изменён"];

export function exportTitles(fields: CustomField[]) {
  return [...IMPORT_COLUMNS.map((column) => column.label), ...sortedFields(fields).map(fieldColumnTitle), ...EXPORT_INFO_COLUMNS];
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function customValueText(field: CustomField, value: ProductCustomValue | undefined): string | number {
  if (!value) return "";
  if (field.field_type === "number") return value.value_number === null ? "" : Number(value.value_number);
  if (field.field_type === "boolean") return value.value_boolean === null ? "" : value.value_boolean ? "Да" : "Нет";
  return value.value_text ?? "";
}

export type ExportContext = {
  fields: CustomField[];
  /** Category id → "Техника / Для кухни / Чайники". */
  categoryPaths: Map<string, string>;
  /** Characteristics of each category (and of products without one: key ""). */
  appliesTo: (field: CustomField, categoryId: string | null) => boolean;
  origin: string;
};

/** One export row in the order of exportTitles(). Prices and stock as numbers, so Excel can count them. */
export function exportRow(
  context: ExportContext,
  product: Product,
  values: ProductCustomValue[],
  barcode: string | undefined,
  media: { main_url: string | null; count: number } | undefined,
): Array<string | number> {
  const byField = new Map(values.map((value) => [value.custom_field_id, value]));
  const cells: Record<string, string | number> = {
    sku: product.sku,
    name: product.name,
    category: product.category_id ? (context.categoryPaths.get(product.category_id) ?? "") : "",
    price: Number(product.price),
    compareAtPrice: product.compare_at_price === null || product.compare_at_price === undefined ? "" : Number(product.compare_at_price),
    // A service has no stock and no barcode of its own: empty cells, so the file goes back in as it is.
    stock: product.kind === "service" ? "" : Number(product.stock),
    barcode: product.kind === "service" ? "" : (barcode ?? ""),
    status: PRODUCT_STATUS_LABELS[product.status],
    shortDescription: product.short_description ?? "",
    description: product.description ?? "",
    keywords: product.keywords.join(", "),
    slug: product.slug ?? "",
    seoTitle: product.seo_title ?? "",
    seoDescription: product.seo_description ?? "",
    showOnSite: product.show_on_site === false ? "Нет" : "Да",
    showInApi: product.is_visible_in_api ? "Да" : "Нет",
  };
  return [
    ...IMPORT_COLUMNS.map((column) => cells[column.key] ?? ""),
    // Values of characteristics the product's category doesn't have stay hidden, as in the card.
    ...sortedFields(context.fields).map((field) =>
      context.appliesTo(field, product.category_id) ? customValueText(field, byField.get(field.id)) : "",
    ),
    media?.main_url ? new URL(media.main_url, context.origin).toString() : "",
    media?.count ?? 0,
    formatDate(product.created_at),
    formatDate(product.updated_at),
  ];
}

const COLUMN_NOTES: Record<string, string> = {
  sku: "По артикулу узнаём товар. Пусто — новый товар, артикул дадим сами.",
  name: "Обязательно для нового товара.",
  category: "Путь через «/»: Бытовая техника / Для кухни / Чайники. Новые категории можно создать при загрузке.",
  price: "Число: 3500 или 99,90.",
  compareAtPrice: "Зачёркнутая цена. 0 — убрать скидку.",
  stock: "Число, 0 или больше. У товаров с вариантами меняется в карточке.",
  barcode: "EAN-13, EAN-8 или UPC-A. Пусто у нового товара — дадим штрих-код магазина.",
  status: "Активен, Скрыт, Нет в наличии или Черновик. Пусто у нового — Активен.",
  shortDescription: "До 300 символов: для списка и бота.",
  description: "До 20 000 символов.",
  keywords: "Через запятую: как ещё называют товар.",
  slug: "Латинские буквы, цифры и дефисы. Пусто — сделаем из названия.",
  seoTitle: "До 120 символов.",
  seoDescription: "До 300 символов.",
  showOnSite: "Да или Нет.",
  showInApi: "Да или Нет. Бот видит только товары в продаже.",
};

/** The template: the columns with one example row, and a sheet that explains them. */
export async function templateWorkbook(fields: CustomField[]) {
  const ordered = sortedFields(fields);
  const titles = [...IMPORT_COLUMNS.map((column) => column.label), ...ordered.map(fieldColumnTitle)];
  const example = [
    ...IMPORT_COLUMNS.map((column) => column.example),
    ...ordered.map((field) => (Array.isArray(field.options) && typeof field.options[0] === "string" ? field.options[0] : "")),
  ];
  const notes: Array<Array<string>> = [
    ["Колонка", "Что писать"],
    ...IMPORT_COLUMNS.map((column) => [column.label, COLUMN_NOTES[column.key] ?? ""]),
    ...ordered.map((field) => [fieldColumnTitle(field), `Характеристика${field.field_type === "boolean" ? ": Да или Нет" : ""}.`]),
    ["", ""],
    ["Главное", "Пустая ячейка ничего не меняет у товара, который уже есть. Лишние колонки можно удалить."],
  ];
  return writeWorkbook([
    { name: "Товары", rows: [titles, example], widths: titles.map((title) => Math.max(12, Math.min(40, title.length + 4))) },
    { name: "Как заполнить", rows: notes, widths: [24, 90] },
  ]);
}
