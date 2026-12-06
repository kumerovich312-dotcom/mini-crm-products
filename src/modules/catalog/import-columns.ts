// Columns of the product import and export: one list for the import page, the server check, the
// export and the template, so a downloaded file goes back in as it is.
// Pure functions, no database access: safe for the browser and the server.

import { barcodeProblem, cleanBarcode, parseMoney, parseQuantity } from "@/modules/catalog/variant-helpers";
import type { ProductStatus } from "@/types/database";

/** Rows in one import. */
export const MAX_IMPORT_ROWS = 50_000;
export const MAX_IMPORT_FILE_MB = 50;
/** Rows per server call; the page also cuts batches by size (see IMPORT_CHARS_PER_REQUEST). */
export const IMPORT_ROWS_PER_REQUEST = 500;
/** Characters of JSON per server call: Cyrillic text is two bytes a character, the body limit is 1 MB. */
export const IMPORT_CHARS_PER_REQUEST = 300_000;
/** Errors per recordImportErrors call. */
export const IMPORT_ERRORS_PER_REQUEST = 1000;
/** SKUs per lookup call (the check step and the photo archive). */
export const IMPORT_SKUS_PER_REQUEST = 5000;
/** Category paths per creation call. */
export const IMPORT_CATEGORY_PATHS_PER_REQUEST = 300;

/** Photo archive: photos a product may have (same as the card), size of one photo. */
export const MAX_PRODUCT_PHOTOS = 10;
export const MAX_ARCHIVE_PHOTO_MB = 20;

export type ImportMode = "upsert" | "update" | "create";

export const IMPORT_MODES: Array<{ value: ImportMode; label: string; hint: string }> = [
  { value: "upsert", label: "Создавать и обновлять", hint: "Новые артикулы — новые товары, знакомые — обновляем." },
  { value: "update", label: "Только обновлять", hint: "Строки с новыми артикулами пропускаем." },
  { value: "create", label: "Только новые", hint: "Товары с уже знакомыми артикулами не трогаем." },
];

export type ImportColumn =
  | "sku"
  | "name"
  | "category"
  | "price"
  | "compareAtPrice"
  | "stock"
  | "barcode"
  | "status"
  | "shortDescription"
  | "description"
  | "keywords"
  | "slug"
  | "seoTitle"
  | "seoDescription"
  | "showOnSite"
  | "showInApi";

export type ImportColumnInfo = {
  key: ImportColumn;
  /** Column title in the export and the template; the import knows it too. */
  label: string;
  /** Other titles the import recognises (compared in lower case, ё as е). */
  aliases: string[];
  /** Example for the template. */
  example: string;
};

export const IMPORT_COLUMNS: ImportColumnInfo[] = [
  { key: "sku", label: "Артикул", aliases: ["sku", "код товара", "артикул товара", "article", "art"], example: "UIT-0124" },
  { key: "name", label: "Название", aliases: ["наименование", "товар", "название товара", "name", "title"], example: "Чайник электрический 1,7 л" },
  { key: "category", label: "Категория", aliases: ["группа", "раздел", "категория товара", "category"], example: "Бытовая техника / Для кухни / Чайники" },
  { key: "price", label: "Цена", aliases: ["цена продажи", "розничная цена", "price"], example: "3500" },
  {
    key: "compareAtPrice",
    label: "Старая цена",
    aliases: ["цена до скидки", "зачёркнутая цена", "зачеркнутая цена", "old price", "compare at price"],
    example: "4200",
  },
  { key: "stock", label: "Остаток", aliases: ["количество", "кол-во", "наличие", "stock", "qty"], example: "14" },
  { key: "barcode", label: "Штрих-код", aliases: ["штрихкод", "ean", "ean-13", "barcode"], example: "4601234567893" },
  { key: "status", label: "Статус", aliases: ["status"], example: "Активен" },
  { key: "shortDescription", label: "Краткое описание", aliases: ["кратко", "short description"], example: "Сталь, автоотключение" },
  { key: "description", label: "Полное описание", aliases: ["описание", "description"], example: "Мощность 2200 Вт, шнур 0,75 м." },
  { key: "keywords", label: "Ключевые слова", aliases: ["keywords", "теги", "синонимы"], example: "электрочайник, чайник" },
  { key: "slug", label: "Адрес страницы", aliases: ["slug", "url", "адрес"], example: "chaynik-elektricheskiy-1-7" },
  { key: "seoTitle", label: "SEO-заголовок", aliases: ["seo заголовок", "seo title", "title страницы"], example: "" },
  { key: "seoDescription", label: "SEO-описание", aliases: ["seo описание", "seo description", "meta description"], example: "" },
  { key: "showOnSite", label: "На сайте", aliases: ["показывать на сайте", "сайт"], example: "Да" },
  { key: "showInApi", label: "Для бота", aliases: ["показывать в api", "в боте", "бот", "api"], example: "Да" },
];

export const IMPORT_COLUMN_LABELS = Object.fromEntries(IMPORT_COLUMNS.map((column) => [column.key, column.label])) as Record<
  ImportColumn,
  string
>;

const IMPORT_COLUMN_KEYS = new Set<string>(IMPORT_COLUMNS.map((column) => column.key));

export function isImportColumn(value: unknown): value is ImportColumn {
  return typeof value === "string" && IMPORT_COLUMN_KEYS.has(value);
}

/** Column titles compared without case, ё, extra spaces and trailing marks ("Цена, сом*" → "цена, сом"). */
export function normalizeHeader(value: string) {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[*:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Which product column each file column fills, by its title: exact titles first, then titles that
 * start with a known one ("Цена, сом"). A product column is filled by one file column at most.
 * Characteristics are matched by their name ("Размер" or "Характеристика: Размер").
 */
export function guessImportMapping(
  fileColumns: string[],
  fields: Array<{ id: string; name: string; key: string }>,
): Record<string, string> {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  const titles = IMPORT_COLUMNS.map((column) => ({
    target: column.key as string,
    names: [column.label, ...column.aliases].map(normalizeHeader),
  }));
  const fieldTitles = fields.map((field) => ({
    target: `field:${field.id}`,
    names: [field.name, field.key, `характеристика ${field.name}`].map(normalizeHeader),
  }));

  const assign = (match: (header: string, name: string) => boolean) => {
    for (const column of fileColumns) {
      if (mapping[column]) continue;
      const header = normalizeHeader(column);
      // The longest matching title wins ("Цена до скидки, сом" is the old price, not the price);
      // on a tie a characteristic wins ("Цвет" is never a product column).
      let best: { target: string; length: number } | null = null;
      for (const item of [...fieldTitles, ...titles]) {
        if (used.has(item.target)) continue;
        for (const name of item.names) {
          if (name && match(header, name) && (!best || name.length > best.length)) best = { target: item.target, length: name.length };
        }
      }
      if (best) {
        mapping[column] = best.target;
        used.add(best.target);
      }
    }
  };
  assign((header, name) => header === name);
  assign((header, name) => name.length >= 3 && (header.startsWith(`${name} `) || header.startsWith(`${name},`)));
  for (const column of fileColumns) mapping[column] ??= "";
  return mapping;
}

/** "3 500", "3 500,50", 3500 → "3500.50"-like text for parseMoney and parseQuantity. */
function numberText(value: string) {
  return value.replace(/[\s  ]/g, "").replace(",", ".");
}

export function parseImportMoney(value: string): number | null {
  return parseMoney(numberText(value));
}

export function parseImportQuantity(value: string): number | null {
  return parseQuantity(numberText(value));
}

export function parseImportNumber(value: string): number | null {
  const number = Number(numberText(value));
  return numberText(value) !== "" && Number.isFinite(number) ? number : null;
}

const YES = new Set(["да", "yes", "y", "1", "true", "+", "показывать", "вкл", "on"]);
const NO = new Set(["нет", "no", "n", "0", "false", "-", "не показывать", "скрыть", "выкл", "off"]);

/** "Да"/"Нет" and their usual spellings; null when it is neither. */
export function parseImportYesNo(value: string): boolean | null {
  const text = normalizeHeader(value);
  if (YES.has(text)) return true;
  if (NO.has(text)) return false;
  return null;
}

export const PRODUCT_STATUS_LABELS: Record<ProductStatus, string> = {
  active: "Активен",
  hidden: "Скрыт",
  out_of_stock: "Нет в наличии",
  draft: "Черновик",
};

const STATUS_WORDS: Record<string, ProductStatus> = {
  активен: "active",
  активный: "active",
  "в продаже": "active",
  active: "active",
  скрыт: "hidden",
  скрытый: "hidden",
  hidden: "hidden",
  "нет в наличии": "out_of_stock",
  "нет на складе": "out_of_stock",
  out_of_stock: "out_of_stock",
  черновик: "draft",
  draft: "draft",
};

export function parseImportStatus(value: string): ProductStatus | null {
  return STATUS_WORDS[normalizeHeader(value)] ?? null;
}

/** "Техника / Для кухни / Чайники", "Техника > Для кухни" or "Техника › Для кухни" → names from the top. */
export function splitCategoryPath(value: string): string[] {
  return value
    .split(/\s*[/>›\\|]\s*/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Path key for matching: case, ё and spaces do not matter. */
export function categoryPathKey(names: string[]) {
  return names.map(normalizeHeader).join("/");
}

export const IMPORT_TEXT_LIMITS = {
  name: 500,
  sku: 100,
  shortDescription: 300,
  description: 20_000,
  keywords: 5_000,
  slug: 100,
  seoTitle: 120,
  seoDescription: 300,
  customValue: 5_000,
} as const;

const SLUG_FORMAT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function splitKeywords(value: string) {
  return [...new Set(value.split(/[,;]+/).map((keyword) => keyword.trim()).filter(Boolean))];
}

/**
 * Why a cell of a product column can't be written, or null. An empty cell is always fine: it leaves
 * the product's value as it is (and gives the default to a new product).
 */
export function importCellProblem(column: ImportColumn, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  switch (column) {
    case "name":
      return value.length > IMPORT_TEXT_LIMITS.name ? `Название — не длиннее ${IMPORT_TEXT_LIMITS.name} символов.` : null;
    case "sku":
      return value.length > IMPORT_TEXT_LIMITS.sku ? `Артикул — не длиннее ${IMPORT_TEXT_LIMITS.sku} символов.` : null;
    case "price":
      return parseImportMoney(value) === null ? "Цена должна быть числом, например 3500 или 99,90." : null;
    case "compareAtPrice":
      return parseImportMoney(value) === null ? "Старая цена должна быть числом, например 4200." : null;
    case "stock":
      return parseImportQuantity(value) === null ? "Остаток должен быть числом 0 или больше." : null;
    case "barcode":
      return barcodeProblem(cleanBarcode(value));
    case "status":
      return parseImportStatus(value) ? null : "Статус: Активен, Скрыт, Нет в наличии или Черновик.";
    case "shortDescription":
      return value.length > IMPORT_TEXT_LIMITS.shortDescription
        ? `Краткое описание — не длиннее ${IMPORT_TEXT_LIMITS.shortDescription} символов.`
        : null;
    case "description":
      return value.length > IMPORT_TEXT_LIMITS.description ? "Полное описание — не длиннее 20 000 символов." : null;
    case "keywords":
      return value.length > IMPORT_TEXT_LIMITS.keywords ? "Ключевые слова — не длиннее 5 000 символов." : null;
    case "slug": {
      const slug = value.toLowerCase();
      return slug.length > IMPORT_TEXT_LIMITS.slug || !SLUG_FORMAT.test(slug)
        ? "Адрес страницы: латинские буквы, цифры и дефисы, например chaynik-elektricheskiy-1-7."
        : null;
    }
    case "seoTitle":
      return value.length > IMPORT_TEXT_LIMITS.seoTitle ? "SEO-заголовок — не длиннее 120 символов." : null;
    case "seoDescription":
      return value.length > IMPORT_TEXT_LIMITS.seoDescription ? "SEO-описание — не длиннее 300 символов." : null;
    case "showOnSite":
    case "showInApi":
      return parseImportYesNo(value) === null ? "Впишите «Да» или «Нет»." : null;
    case "category":
      return splitCategoryPath(value).length > 3 ? "Категорий может быть не больше трёх уровней." : null;
  }
}

/** A characteristic cell: why it can't be written, or null. Select values may be new (they are added to the list). */
export function importFieldProblem(field: { name: string; field_type: string }, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.length > IMPORT_TEXT_LIMITS.customValue) return `«${field.name}» — не длиннее 5 000 символов.`;
  if (field.field_type === "number") {
    const number = parseImportNumber(value);
    return number === null || Math.abs(number) >= 1e10 ? `«${field.name}» должно быть числом.` : null;
  }
  if (field.field_type === "boolean" && parseImportYesNo(value) === null) return `«${field.name}»: впишите «Да» или «Нет».`;
  return null;
}
