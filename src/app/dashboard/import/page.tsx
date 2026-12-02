"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ExcelJS from "exceljs";
import { parse as parseCsv } from "papaparse";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Play,
  UploadCloud,
} from "lucide-react";

import { categorySelectOptions, fieldAppliesToCategory } from "@/modules/catalog/category-tree";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { selectClassName } from "@/components/ui/select-style";
import { logAppError } from "@/lib/errors";
import type { Category, CustomField } from "@/types/database";

import {
  finishImport as finishImportAction,
  importProductsChunk,
  loadImportReferenceData,
  recordImportErrors,
  startImport,
  type ImportErrorItem,
  type ImportProductRow,
} from "@/modules/catalog/import.actions";

type ImportRow = Record<string, string>;
type ImportResult = {
  totalRows: number;
  successRows: number;
  createdRows: number;
  updatedRows: number;
  errorRows: number;
  errors: ImportErrorItem[];
};

const steps = [
  "Загрузка файла",
  "Предпросмотр данных",
  "Сопоставление колонок",
  "Проверка ошибок",
  "Результат импорта",
];

const standardFields = [
  { value: "name", label: "name", type: "Системное" },
  { value: "sku", label: "sku", type: "Системное" },
  { value: "category", label: "category", type: "Системное" },
  { value: "price", label: "price", type: "Системное" },
  { value: "stock", label: "stock", type: "Системное" },
  { value: "description", label: "description", type: "Системное" },
  { value: "keywords", label: "keywords", type: "Системное" },
  { value: "status", label: "status", type: "Системное" },
];

const selectClass = selectClassName;
const MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_IMPORT_ROWS = 5000;
// Limits of one server action call (see ./actions.ts). Batches are also cut by size so a
// request stays well under the 1 MB server action body limit.
const MAX_PRODUCTS_PER_REQUEST = 200;
const MAX_ERRORS_PER_REQUEST = 1000;
const MAX_REQUEST_CHARS = 300_000;
const MAX_ERROR_VALUE_LENGTH = 1000;

function formatFileSize(size: number) {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function normalize(value: string) {
  return value.trim().toLowerCase();
}

function getCell(row: ImportRow, column: string | undefined) {
  return column ? String(row[column] ?? "").trim() : "";
}

function chunkBySize<T>(items: T[], maxItems: number, maxChars: number) {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentChars = 0;

  for (const item of items) {
    const itemChars = JSON.stringify(item).length;

    if (current.length > 0 && (current.length >= maxItems || currentChars + itemChars > maxChars)) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }

    current.push(item);
    currentChars += itemChars;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

function cellToString(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) return cellToString(value.result);
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((item) => typeof item?.text === "string" ? item.text : "").join("");
    }
  }
  return String(value).trim();
}

async function parseImportFile(file: File) {
  if (/\.csv$/i.test(file.name)) {
    const csv = await file.text();
    const result = parseCsv<string[]>(csv, { skipEmptyLines: true });
    if (result.errors.length > 0) throw new Error(result.errors[0]?.message ?? "CSV parse error.");
    return result.data.map((row) => row.map(cellToString));
  }

  const data = await file.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    rows.push(values.map(cellToString));
  });
  return rows;
}

function guessMapping(columns: string[], customFields: CustomField[]) {
  const aliases: Record<string, string[]> = {
    name: ["name", "название", "товар", "наименование"],
    sku: ["sku", "артикул", "код"],
    category: ["category", "категория"],
    price: ["price", "цена"],
    stock: ["stock", "остаток", "количество"],
    description: ["description", "описание"],
    keywords: ["keywords", "ключевые слова"],
    status: ["status", "статус"],
  };

  return columns.reduce<Record<string, string>>((acc, column) => {
    const normalizedColumn = normalize(column);
    const standardField = standardFields.find((field) =>
      aliases[field.value]?.some((alias) => normalizedColumn.includes(alias)),
    );
    const customField = customFields.find(
      (field) => normalizedColumn === normalize(field.key) || normalizedColumn === normalize(field.name),
    );

    acc[column] = standardField?.value ?? (customField ? `custom_field:${customField.key}` : "");
    return acc;
  }, {});
}

function findMappedColumn(mapping: Record<string, string>, field: string) {
  return Object.entries(mapping).find(([, mappedField]) => mappedField === field)?.[0];
}

function normalizePath(value: string) {
  return value
    .split(/[/>›]/)
    .map((part) => normalize(part))
    .filter(Boolean)
    .join("/");
}

function buildCategoryMapping(rows: ImportRow[], categoryColumn: string | undefined, categories: Category[]) {
  if (!categoryColumn) {
    return {};
  }

  // "Обувь / Кроссовки", "Обувь > Кроссовки" and "Обувь › Кроссовки" match the full path; a plain name
  // matches the first category with that name.
  const byPath = new Map(categorySelectOptions(categories).map((option) => [normalizePath(option.path), option.id]));
  return Array.from(new Set(rows.map((row) => getCell(row, categoryColumn)).filter(Boolean))).reduce<Record<string, string>>(
    (acc, categoryName) => {
      const pathMatch = /[/>›]/.test(categoryName) ? byPath.get(normalizePath(categoryName)) : undefined;
      const matchedCategory = categories.find((category) => normalize(category.name) === normalize(categoryName));
      acc[categoryName] = pathMatch ?? matchedCategory?.id ?? "";
      return acc;
    },
    {},
  );
}

export default function ImportPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState(0);
  const [selectedFile, setSelectedFile] = useState<{ file: File; name: string; size: string } | null>(null);
  const [columns, setColumns] = useState<string[]>([]);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [categoryMapping, setCategoryMapping] = useState<Record<string, string>>({});
  const [defaultCategoryId, setDefaultCategoryId] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const categoryOptions = useMemo(() => categorySelectOptions(categories), [categories]);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [validationErrors, setValidationErrors] = useState<ImportErrorItem[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const progress = useMemo(() => ((step + 1) / steps.length) * 100, [step]);
  const systemFields = useMemo(
    () => [
      { value: "", label: "Не импортировать", type: "—" },
      ...standardFields,
      ...customFields.map((field) => ({
        value: `custom_field:${field.key}`,
        label: `custom_field: ${field.key}`,
        type: "Пользовательское",
      })),
    ],
    [customFields],
  );
  const categoryColumn = useMemo(() => findMappedColumn(mapping, "category"), [mapping]);
  const fileCategories = useMemo(() => {
    if (!categoryColumn) {
      return [];
    }

    return Array.from(new Set(rows.map((row) => getCell(row, categoryColumn)).filter(Boolean))).sort((first, second) =>
      first.localeCompare(second, "ru"),
    );
  }, [categoryColumn, rows]);
  const hasUnmappedCategories = useMemo(() => {
    if (!categoryColumn) {
      return !defaultCategoryId;
    }

    return fileCategories.some((category) => !categoryMapping[category]);
  }, [categoryColumn, categoryMapping, defaultCategoryId, fileCategories]);

  const loadReferenceData = useCallback(async () => {
    const referenceResult = await loadImportReferenceData();

    if (!referenceResult.ok) {
      setPageError(referenceResult.error);
      setCategories([]);
      setCustomFields([]);
      return;
    }

    setCategories(referenceResult.data.categories);
    setCustomFields(referenceResult.data.customFields);
  }, []);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  async function chooseFile(file: File | undefined) {
    if (!file) {
      return;
    }

    setPageError(null);
    setValidationErrors([]);
    setResult(null);

    if (!/\.(xlsx|csv)$/i.test(file.name)) {
      setPageError("Поддерживаются только .xlsx и .csv файлы.");
      return;
    }

    if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
      setPageError("Файл слишком большой. Максимальный размер импорта: 10 MB.");
      return;
    }

    setIsBusy(true);

    try {
      const rawRows = await parseImportFile(file);
      const header = (rawRows[0] ?? []).map((value) => String(value).trim()).filter(Boolean);
      const parsedRows = rawRows
        .slice(1)
        .map((rawRow) =>
          header.reduce<ImportRow>((acc, column, index) => {
            acc[column] = String(rawRow[index] ?? "").trim();
            return acc;
          }, {}),
        )
        .filter((row) => Object.values(row).some((value) => value.trim()));

      if (parsedRows.length > MAX_IMPORT_ROWS) {
        setPageError(`Слишком много строк. Максимум для одного импорта: ${MAX_IMPORT_ROWS}.`);
        return;
      }

      if (header.length === 0 || parsedRows.length === 0) {
        setPageError("Файл пустой или не содержит строк для импорта.");
        return;
      }

      setSelectedFile({ file, name: file.name, size: formatFileSize(file.size) });
      setColumns(header);
      setRows(parsedRows);
      const guessedMapping = guessMapping(header, customFields);
      const guessedCategoryColumn = findMappedColumn(guessedMapping, "category");
      setMapping(guessedMapping);
      setCategoryMapping(buildCategoryMapping(parsedRows, guessedCategoryColumn, categories));
      setDefaultCategoryId("");
      setStep(1);
    } catch (error) {
      logAppError("Import file parse error", error);
      setPageError("Не удалось прочитать файл.");
    } finally {
      setIsBusy(false);
    }
  }

  function validateRows() {
    const errors: ImportErrorItem[] = [];
    const nameColumn = findMappedColumn(mapping, "name");
    const skuColumn = findMappedColumn(mapping, "sku");
    const priceColumn = findMappedColumn(mapping, "price");
    const stockColumn = findMappedColumn(mapping, "stock");
    const seenSkus = new Set<string>();

    rows.forEach((row, index) => {
      const rowNumber = index + 2;
      const name = getCell(row, nameColumn);
      const sku = getCell(row, skuColumn).toUpperCase();
      const category = getCell(row, categoryColumn);
      const price = getCell(row, priceColumn);
      const stock = getCell(row, stockColumn);

      if (!name) {
        errors.push({ row: rowNumber, field: "name", value: "", error: "Название товара обязательно." });
      }

      if (sku) {
        if (seenSkus.has(sku)) {
          errors.push({ row: rowNumber, field: "sku", value: sku, error: "SKU повторяется в файле." });
        }

        seenSkus.add(sku);
      }

      if (price && Number.isNaN(Number(price))) {
        errors.push({ row: rowNumber, field: "price", value: price, error: "Цена должна быть числом." });
      }

      if (stock && (!Number.isInteger(Number(stock)) || Number(stock) < 0)) {
        errors.push({ row: rowNumber, field: "stock", value: stock, error: "Остаток должен быть целым числом >= 0." });
      }

      if (categoryColumn) {
        if (category && !categoryMapping[category]) {
          errors.push({ row: rowNumber, field: "category", value: category, error: "Категория не сопоставлена." });
        }
      } else if (!defaultCategoryId) {
        errors.push({ row: rowNumber, field: "category", value: "", error: "Выберите категорию для всех товаров." });
      }

      const rowCategoryId = (categoryColumn ? categoryMapping[category] : defaultCategoryId) || null;
      customFields
        .filter((field) => field.is_required && fieldAppliesToCategory(field, rowCategoryId, categories))
        .forEach((field) => {
          const column = findMappedColumn(mapping, `custom_field:${field.key}`);
          const value = getCell(row, column);

          if (!value) {
            errors.push({
              row: rowNumber,
              field: field.key,
              value: "",
              error: "Обязательное пользовательское поле не заполнено.",
            });
          }
        });
    });

    setValidationErrors(errors);
    return errors;
  }

  function runValidation() {
    if (hasUnmappedCategories) {
      alert("Есть несопоставленные категории. Выберите категорию в системе для каждой категории из файла.");
    }

    setPageError(null);
    validateRows();
    setStep(3);
  }

  async function runImport() {
    if (hasUnmappedCategories) {
      alert("Есть несопоставленные категории. Выберите категорию в системе для каждой категории из файла.");
      return;
    }

    setIsBusy(true);
    setPageError(null);

    const errors = validateRows();
    const invalidRows = new Set(errors.map((error) => error.row));
    const nameColumn = findMappedColumn(mapping, "name");
    const skuColumn = findMappedColumn(mapping, "sku");
    const priceColumn = findMappedColumn(mapping, "price");
    const stockColumn = findMappedColumn(mapping, "stock");
    const descriptionColumn = findMappedColumn(mapping, "description");
    const keywordsColumn = findMappedColumn(mapping, "keywords");
    const statusColumn = findMappedColumn(mapping, "status");
    const customFieldColumns = customFields.map((field) => ({
      field,
      column: findMappedColumn(mapping, `custom_field:${field.key}`),
    }));
    const productRows: ImportProductRow[] = [];
    const processingErrors: ImportErrorItem[] = [];

    rows.forEach((row, index) => {
      const rowNumber = index + 2;

      if (invalidRows.has(rowNumber)) {
        return;
      }

      const categoryName = getCell(row, categoryColumn);
      const mappedCategoryId = categoryColumn ? categoryMapping[categoryName] : defaultCategoryId;
      const productRow: ImportProductRow = {
        rowNumber,
        name: getCell(row, nameColumn),
        sku: getCell(row, skuColumn),
        categoryId: mappedCategoryId || null,
        price: getCell(row, priceColumn),
        stock: getCell(row, stockColumn),
        status: getCell(row, statusColumn),
        description: getCell(row, descriptionColumn),
        keywords: getCell(row, keywordsColumn),
        customValues: customFieldColumns.flatMap(({ field, column }) => {
          const value = getCell(row, column);
          return column && value ? [{ fieldId: field.id, value }] : [];
        }),
      };

      if (JSON.stringify(productRow).length > MAX_REQUEST_CHARS) {
        processingErrors.push({
          row: rowNumber,
          field: "product",
          value: productRow.sku,
          error: "Строка слишком большая для импорта.",
        });
        invalidRows.add(rowNumber);
        return;
      }

      productRows.push(productRow);
    });

    // Rows with an SKU from the file are saved first, so SKUs generated for the other rows
    // never collide with an SKU that appears later in the file.
    const orderedRows = [...productRows.filter((row) => row.sku), ...productRows.filter((row) => !row.sku)];
    let importId: string | null = null;
    let createdRows = 0;
    let updatedRows = 0;

    function stopImport(message: string) {
      setPageError(message);

      if (importId) {
        void finishImportAction(importId, true);
      }

      setIsBusy(false);
    }

    try {
      const started = await startImport({ fileName: selectedFile?.name ?? "import", totalRows: rows.length });

      if (!started.ok) {
        stopImport(started.error);
        return;
      }

      importId = started.data.importId;

      const errorPayload = [...errors, ...processingErrors].map((error) => ({
        ...error,
        value: error.value.slice(0, MAX_ERROR_VALUE_LENGTH),
      }));

      for (const batch of chunkBySize(errorPayload, MAX_ERRORS_PER_REQUEST, MAX_REQUEST_CHARS)) {
        const recorded = await recordImportErrors(importId, batch);

        if (!recorded.ok) {
          stopImport(recorded.error);
          return;
        }
      }

      for (const batch of chunkBySize(orderedRows, MAX_PRODUCTS_PER_REQUEST, MAX_REQUEST_CHARS)) {
        const saved = await importProductsChunk(importId, batch);

        if (!saved.ok) {
          stopImport(saved.error);
          return;
        }

        createdRows += saved.data.created;
        updatedRows += saved.data.updated;
        saved.data.errors.forEach((error) => {
          processingErrors.push(error);
          invalidRows.add(error.row);
        });
      }

      const finished = await finishImportAction(importId, false);

      if (!finished.ok) {
        setPageError(finished.error);
      }
    } catch (error) {
      logAppError("Import run error", error);
      stopImport("Не удалось выполнить импорт. Попробуйте ещё раз.");
      return;
    }

    processingErrors.sort((first, second) => first.row - second.row);
    errors.push(...processingErrors);

    const successRows = rows.length - invalidRows.size;

    setResult({
      totalRows: rows.length,
      successRows,
      createdRows,
      updatedRows,
      errorRows: errors.length,
      errors,
    });
    setValidationErrors(errors);
    setStep(4);
    setIsBusy(false);
  }

  function prevStep() {
    setStep((current) => Math.max(current - 1, 0));
  }

  function finishImport() {
    setStep(0);
    setSelectedFile(null);
    setColumns([]);
    setRows([]);
    setMapping({});
    setValidationErrors([]);
    setResult(null);
  }

  return (
    <>
      <PageHeader
        title="Импорт товаров"
        description="Товары, цены, остатки и характеристики из файла .xlsx или .csv. Фото и видео не импортируются."
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      <Card className="mb-6">
        <CardContent className="p-5">
          <div className="mb-4 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
          </div>
          <div className="grid gap-3 md:grid-cols-5">
            {steps.map((label, index) => (
              <div
                key={label}
                className={`rounded-lg border p-3 ${
                  index === step
                    ? "border-blue-200 bg-blue-50 text-blue-700"
                    : index < step
                      ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                      : "bg-white text-muted-foreground"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="flex size-6 items-center justify-center rounded-full bg-white text-xs font-semibold">
                    {index + 1}
                  </span>
                  <span className="text-sm font-medium">{label}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {step === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Шаг 1 — Загрузка файла</CardTitle>
            <CardDescription>Выберите Excel или CSV файл с товарами.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <input
              ref={inputRef}
              className="hidden"
              type="file"
              accept=".xlsx,.csv"
              onChange={(event) => void chooseFile(event.target.files?.[0])}
            />
            <div
              className="rounded-lg border border-dashed border-blue-200 bg-blue-50/50 p-8 text-center"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                void chooseFile(event.dataTransfer.files[0]);
              }}
            >
              <div className="mx-auto flex size-12 items-center justify-center rounded-lg bg-white text-primary shadow-soft">
                <UploadCloud className="size-6" />
              </div>
              <h3 className="mt-4 text-sm font-semibold">Перетащите Excel/CSV файл сюда</h3>
              <p className="mt-1 text-sm text-muted-foreground">Поддерживаются .xlsx и .csv</p>
              <Button className="mt-4" type="button" onClick={() => inputRef.current?.click()} disabled={isBusy}>
                {isBusy ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
                Выбрать файл
              </Button>
            </div>
            {selectedFile ? (
              <div className="flex items-center justify-between rounded-lg border bg-white p-4">
                <div>
                  <p className="text-sm font-medium">{selectedFile.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{selectedFile.size}</p>
                </div>
                <Badge className="bg-blue-50 text-blue-700">Файл выбран</Badge>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {step === 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>Шаг 2 — Предпросмотр данных</CardTitle>
            <CardDescription>Первые 10 строк файла и найденные колонки.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-4 flex flex-wrap gap-2">
              {columns.map((column) => (
                <Badge key={column} className="bg-blue-50 text-blue-700">
                  {column}
                </Badge>
              ))}
            </div>
            <div className="overflow-hidden rounded-lg border">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] border-collapse bg-white text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      {columns.map((column) => (
                        <th key={column} className="px-4 py-3 font-medium">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 10).map((row, index) => (
                      <tr key={index} className="border-t">
                        {columns.map((column) => (
                          <td key={column} className="px-4 py-3">
                            {row[column]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle>Шаг 3 — Сопоставление колонок</CardTitle>
            <CardDescription>Свяжите колонки файла с полями системы.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-hidden rounded-lg border">
              <table className="w-full border-collapse bg-white text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">Колонка файла</th>
                    <th className="px-4 py-3 font-medium">Поле системы</th>
                    <th className="px-4 py-3 font-medium">Тип поля</th>
                    <th className="px-4 py-3 font-medium">Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {columns.map((column) => {
                    const selectedField = systemFields.find((field) => field.value === mapping[column]);

                    return (
                      <tr key={column} className="border-t">
                        <td className="px-4 py-3 font-medium">{column}</td>
                        <td className="px-4 py-3">
                          <select
                            className={selectClass}
                            disabled={isBusy}
                            value={mapping[column] ?? ""}
                            onChange={(event) => {
                              const nextMapping = { ...mapping, [column]: event.target.value };
                              const nextCategoryColumn = findMappedColumn(nextMapping, "category");

                              setMapping(nextMapping);
                              setCategoryMapping(buildCategoryMapping(rows, nextCategoryColumn, categories));
                              setDefaultCategoryId("");
                            }}
                          >
                            {systemFields.map((field) => (
                              <option key={field.value} value={field.value}>
                                {field.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{selectedField?.type ?? "—"}</td>
                        <td className="px-4 py-3">
                          <Badge className={mapping[column] ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-700"}>
                            {mapping[column] ? "Сопоставлено" : "Пропуск"}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-6 rounded-lg border bg-white">
              <div className="border-b p-4">
                <h3 className="text-sm font-semibold">Сопоставление категорий</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  Категории из файла не создаются автоматически. Выберите существующую категорию в системе.
                </p>
              </div>
              {categoryColumn ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[620px] border-collapse text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3 font-medium">Категория из файла</th>
                        <th className="px-4 py-3 font-medium">Категория в системе</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fileCategories.map((categoryName) => (
                        <tr key={categoryName} className="border-t">
                          <td className="px-4 py-3 font-medium">{categoryName}</td>
                          <td className="px-4 py-3">
                            <select
                              className={selectClass}
                              disabled={isBusy || categories.length === 0}
                              value={categoryMapping[categoryName] ?? ""}
                              onChange={(event) =>
                                setCategoryMapping((current) => ({ ...current, [categoryName]: event.target.value }))
                              }
                            >
                              <option value="">Выберите категорию</option>
                              {categoryOptions.map((option) => (
                                <option key={option.id} value={option.id}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="space-y-2 p-4">
                  <p className="text-sm text-muted-foreground">Категория для всех товаров</p>
                  <select
                    className={selectClass}
                    disabled={isBusy || categories.length === 0}
                    value={defaultCategoryId}
                    onChange={(event) => setDefaultCategoryId(event.target.value)}
                  >
                    <option value="">Выберите категорию</option>
                    {categoryOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>Шаг 4 — Проверка ошибок</CardTitle>
            <CardDescription>Ошибки, найденные перед импортом.</CardDescription>
          </CardHeader>
          <CardContent>
            {validationErrors.length === 0 ? (
              <div className="rounded-lg border bg-emerald-50 p-5 text-sm text-emerald-700">
                Ошибок не найдено. Можно запускать импорт.
              </div>
            ) : (
              <ErrorsTable errors={validationErrors} />
            )}
          </CardContent>
        </Card>
      ) : null}

      {step === 4 ? (
        <Card>
          <CardHeader>
            <CardTitle>Шаг 5 — Результат импорта</CardTitle>
            <CardDescription>Итоговые показатели импорта.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              {[
                ["Всего строк", result?.totalRows ?? 0],
                ["Успешно", result?.successRows ?? 0],
                ["С ошибками", result?.errorRows ?? 0],
                ["Создано", result?.createdRows ?? 0],
                ["Обновлено", result?.updatedRows ?? 0],
              ].map(([label, value]) => (
                <Card key={label}>
                  <CardContent className="p-5">
                    <p className="text-sm text-muted-foreground">{label}</p>
                    <p className="mt-2 text-2xl font-semibold">{value}</p>
                  </CardContent>
                </Card>
              ))}
            </div>
            {result?.errors.length ? <ErrorsTable errors={result.errors} /> : null}
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={prevStep} disabled={step === 0 || isBusy}>
          <ArrowLeft />
          Назад
        </Button>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {step === 1 ? (
            <Button onClick={() => setStep(2)}>
              Продолжить
              <ArrowRight />
            </Button>
          ) : null}
          {step === 2 ? (
            <Button onClick={runValidation} disabled={isBusy}>
              {isBusy ? <Loader2 className="animate-spin" /> : <AlertTriangle />}
              Запустить проверку
            </Button>
          ) : null}
          {step === 3 ? (
            <Button onClick={() => void runImport()} disabled={isBusy || hasUnmappedCategories}>
              {isBusy ? <Loader2 className="animate-spin" /> : <Play />}
              Запустить импорт
            </Button>
          ) : null}
          {step === 4 ? (
            <Button onClick={finishImport}>
              <CheckCircle2 />
              Завершить
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}

function ErrorsTable({ errors }: { errors: ImportErrorItem[] }) {
  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-collapse bg-white text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Строка</th>
              <th className="px-4 py-3 font-medium">Поле</th>
              <th className="px-4 py-3 font-medium">Значение</th>
              <th className="px-4 py-3 font-medium">Ошибка</th>
            </tr>
          </thead>
          <tbody>
            {errors.map((item, index) => (
              <tr key={`${item.row}-${item.field}-${index}`} className="border-t">
                <td className="px-4 py-3">{item.row}</td>
                <td className="px-4 py-3 font-medium">{item.field}</td>
                <td className="px-4 py-3 text-muted-foreground">{item.value || "пусто"}</td>
                <td className="px-4 py-3 text-red-700">{item.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
