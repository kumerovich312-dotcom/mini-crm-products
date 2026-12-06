"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Images,
  Info,
  Loader2,
  Play,
  Square,
  UploadCloud,
} from "lucide-react";

import {
  downloadBlob,
  fileDate,
  readTableFile,
  templateWorkbook,
  writeWorkbook,
  sortedFields,
} from "@/components/import/import-files";
import { PhotoArchiveImport } from "@/components/import/photo-archive-import";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { selectClassName } from "@/components/ui/select-style";
import { logAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { MAX_CATEGORY_DEPTH, categorySelectOptions, flattenCategoryTree } from "@/modules/catalog/category-tree";
import { createCategoriesFromPaths } from "@/modules/catalog/categories.actions";
import {
  IMPORT_CATEGORY_PATHS_PER_REQUEST,
  IMPORT_CHARS_PER_REQUEST,
  IMPORT_COLUMNS,
  IMPORT_COLUMN_LABELS,
  IMPORT_ERRORS_PER_REQUEST,
  IMPORT_MODES,
  IMPORT_ROWS_PER_REQUEST,
  IMPORT_SKUS_PER_REQUEST,
  MAX_IMPORT_FILE_MB,
  MAX_IMPORT_ROWS,
  categoryPathKey,
  guessImportMapping,
  importCellProblem,
  importFieldProblem,
  isImportColumn,
  normalizeHeader,
  splitCategoryPath,
  type ImportColumn,
  type ImportMode,
} from "@/modules/catalog/import-columns";
import {
  finishImport,
  importProductsChunk,
  loadImportReferenceData,
  lookupImportSkus,
  recordImportErrors,
  startImport,
  type ImportErrorItem,
  type ImportProductRow,
} from "@/modules/catalog/import.actions";
import type { Category, CustomField } from "@/types/database";

const STEPS = ["Файл", "Колонки и категории", "Проверка", "Запись", "Фото архивом"];
/** One word under the step's number, for a phone: five steps share one row there. */
const STEPS_SHORT = ["Файл", "Колонки", "Проверка", "Запись", "Фото"];
const PHOTO_STEP = 4;
const NEW_CATEGORY = "__new__";
const ERRORS_SHOWN = 200;
const EXAMPLE_ROWS = 200;

type FileRow = { line: number; cells: string[] };
type ParsedFile = { name: string; size: number; headers: string[]; rows: FileRow[]; lastLine: number };

type FileCategory = {
  key: string;
  names: string[];
  label: string;
  rows: number;
  matchId: string | null;
};

type CheckResult = {
  creates: number;
  updates: number;
  skips: number;
  errorRows: number;
  /** File lines that go to the server: rows to write and rows the mode skips (the server counts them). */
  writeLines: Set<number>;
  errors: ImportErrorItem[];
};

type WriteState = {
  phase: "running" | "done" | "stopped" | "failed";
  total: number;
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  categoriesCreated: number;
  errors: ImportErrorItem[];
  startedAt: number;
  message: string | null;
};

const number = (value: number) => value.toLocaleString("ru-RU");

function plural(count: number, one: string, few: string, many: string) {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

function formatFileSize(size: number) {
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} КБ`
    : `${(size / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
}

function chunkBySize<T>(items: T[], maxItems: number, maxChars: number) {
  const chunks: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  for (const item of items) {
    const size = JSON.stringify(item).length;
    if (current.length > 0 && (current.length >= maxItems || chars + size > maxChars)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** The file's table: the first non-empty row is the header; empty rows are left out, Excel row numbers kept. */
function toParsedFile(file: File, table: string[][]): ParsedFile | string {
  const headerIndex = table.findIndex((row) => row.some((cell) => cell.trim()));
  if (headerIndex < 0) return "Файл пустой.";
  const width = Math.max(...table.map((row) => row.length));
  const headers = Array.from({ length: width }, (_, index) => table[headerIndex][index]?.trim() || `Колонка ${index + 1}`);
  const rows: FileRow[] = [];
  for (let index = headerIndex + 1; index < table.length; index += 1) {
    const cells = table[index] ?? [];
    if (cells.some((cell) => cell.trim())) rows.push({ line: index + 1, cells });
  }
  if (rows.length === 0) return "В файле нет строк с товарами — только заголовок.";
  if (rows.length > MAX_IMPORT_ROWS) {
    return `В файле ${number(rows.length)} строк, за раз — не больше ${number(MAX_IMPORT_ROWS)}. Разделите файл на части.`;
  }
  return { name: file.name, size: file.size, headers, rows, lastLine: rows[rows.length - 1].line };
}

function cell(row: FileRow, index: number) {
  return index >= 0 ? (row.cells[index] ?? "").trim() : "";
}

/** Distinct categories of the file with the matching category of the catalog, if any. */
function fileCategoriesOf(parsed: ParsedFile | null, index: number, categories: Category[]): FileCategory[] {
  if (!parsed || index < 0) return [];
  const flat = flattenCategoryTree(categories);
  const byPath = new Map(flat.map((row) => [categoryPathKey(row.path), row.id]));
  // A plain name ("Кроссовки") matches a category with that name, the shallowest first.
  const byName = new Map<string, string>();
  [...flat].sort((a, b) => a.depth - b.depth).forEach((row) => {
    const key = normalizeHeader(row.name);
    if (!byName.has(key)) byName.set(key, row.id);
  });

  const found = new Map<string, FileCategory>();
  for (const row of parsed.rows) {
    const value = cell(row, index);
    if (!value) continue;
    const names = splitCategoryPath(value);
    if (names.length === 0) continue;
    const key = categoryPathKey(names);
    const entry = found.get(key);
    if (entry) {
      entry.rows += 1;
      continue;
    }
    const matchId = byPath.get(key) ?? (names.length === 1 ? (byName.get(normalizeHeader(names[0])) ?? null) : null);
    found.set(key, { key, names, label: names.join(" / "), rows: 1, matchId });
  }
  return [...found.values()].sort((a, b) => Number(Boolean(a.matchId)) - Number(Boolean(b.matchId)) || b.rows - a.rows);
}

export default function ImportPage({ searchParams }: { searchParams: Promise<{ photos?: string }> }) {
  // "Фото архивом ZIP" in the products page menu opens straight on the photos step.
  const { photos } = use(searchParams);
  const inputRef = useRef<HTMLInputElement>(null);
  const stopRef = useRef(false);
  const [step, setStep] = useState(photos ? PHOTO_STEP : 0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [fields, setFields] = useState<CustomField[]>([]);
  const [canCreateCategories, setCanCreateCategories] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [mode, setMode] = useState<ImportMode>("upsert");
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [defaultCategoryId, setDefaultCategoryId] = useState("");
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [write, setWrite] = useState<WriteState | null>(null);

  const categoryOptions = useMemo(() => categorySelectOptions(categories), [categories]);
  const fieldsById = useMemo(() => new Map(fields.map((field) => [field.id, field])), [fields]);
  const productColumns = useMemo(
    () =>
      targets.flatMap((target, index) => (isImportColumn(target) ? [{ key: target as ImportColumn, index }] : [])),
    [targets],
  );
  const fieldColumns = useMemo(
    () =>
      targets.flatMap((target, index) => {
        const field = target.startsWith("field:") ? fieldsById.get(target.slice(6)) : undefined;
        return field ? [{ field, index }] : [];
      }),
    [targets, fieldsById],
  );
  const indexOf = useCallback((key: ImportColumn) => targets.indexOf(key), [targets]);
  const categoryIndex = indexOf("category");
  const fileCategories = useMemo(
    () => fileCategoriesOf(parsed, categoryIndex, categories),
    [parsed, categoryIndex, categories],
  );
  const writing = write?.phase === "running";

  const loadReference = useCallback(async () => {
    const result = await loadImportReferenceData();
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setCategories(result.data.categories);
    setFields(result.data.customFields);
    setCanCreateCategories(result.data.canCreateCategories);
  }, []);

  useEffect(() => {
    void loadReference();
  }, [loadReference]);

  // A new file or a new category column: new categories are created unless chosen otherwise.
  useEffect(() => {
    setDecisions((current) => {
      const next: Record<string, string> = {};
      for (const item of fileCategories) {
        const canCreate = canCreateCategories && item.names.length <= MAX_CATEGORY_DEPTH;
        next[item.key] = current[item.key] ?? item.matchId ?? (canCreate ? NEW_CATEGORY : "");
      }
      return next;
    });
  }, [fileCategories, canCreateCategories]);

  useEffect(() => {
    if (!writing) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [writing]);

  async function downloadTemplate() {
    downloadBlob(await templateWorkbook(fields), "shablon-importa-tovarov.xlsx");
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    setPageError(null);
    if (!/\.(xlsx|csv)$/i.test(file.name)) {
      setPageError("Подойдёт файл .xlsx или .csv. Старый .xls откройте в Excel и сохраните как .xlsx.");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_MB * 1024 * 1024) {
      setPageError(`Файл больше ${MAX_IMPORT_FILE_MB} МБ. Разделите его на части.`);
      return;
    }
    setIsReading(true);
    try {
      const result = toParsedFile(file, await readTableFile(file));
      if (typeof result === "string") {
        setPageError(result);
        return;
      }
      setParsed(result);
      const guessed = guessImportMapping(result.headers, fields);
      setTargets(result.headers.map((header) => guessed[header] ?? ""));
      setDecisions({});
      setDefaultCategoryId("");
      setCheck(null);
      setWrite(null);
      setMappingError(null);
      setStep(1);
    } catch (error) {
      logAppError("Import file parse error", error);
      setPageError("Не удалось прочитать файл. Откройте его в Excel и сохраните заново как .xlsx.");
    } finally {
      setIsReading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function setTarget(index: number, target: string) {
    setTargets((current) => current.map((value, position) => (position === index ? target : value === target && target ? "" : value)));
    setCheck(null);
    setMappingError(null);
  }

  /** Every row checked with the server's rules, then the SKUs compared with the catalog. */
  async function runCheck() {
    if (!parsed) return;
    const skuIndex = indexOf("sku");
    const nameIndex = indexOf("name");
    const barcodeIndex = indexOf("barcode");
    if (productColumns.length + fieldColumns.length === 0) {
      setMappingError("Выберите, какие колонки загружать.");
      return;
    }
    if (mode === "update" && skuIndex < 0) {
      setMappingError("Чтобы обновлять товары, нужна колонка «Артикул»: по ней узнаём товар.");
      return;
    }
    if (skuIndex < 0 && nameIndex < 0) {
      setMappingError("Нужна колонка «Название» или «Артикул».");
      return;
    }
    if (productColumns.length === 1 && skuIndex >= 0 && fieldColumns.length === 0) {
      setMappingError("Кроме артикула, выберите хотя бы одну колонку, которую загружать.");
      return;
    }

    setMappingError(null);
    setIsChecking(true);
    setStep(2);
    try {
      const errors: ImportErrorItem[] = [];
      const badLines = new Set<number>();
      const skuLines = new Map<string, number>();
      const barcodeLines = new Map<string, number>();
      const fail = (line: number, field: string, value: string, error: string) => {
        errors.push({ row: line, field, value, error });
        badLines.add(line);
      };

      for (const row of parsed.rows) {
        for (const { key, index } of productColumns) {
          const value = cell(row, index);
          const problem = value ? importCellProblem(key, value) : null;
          if (problem) fail(row.line, IMPORT_COLUMN_LABELS[key], value, problem);
        }
        for (const { field, index } of fieldColumns) {
          const value = cell(row, index);
          const problem = value ? importFieldProblem(field, value) : null;
          if (problem) fail(row.line, field.name, value, problem);
        }
        const sku = cell(row, skuIndex).toUpperCase();
        if (sku) {
          const first = skuLines.get(sku);
          if (first) fail(row.line, "Артикул", sku, `Артикул повторяется в файле (строка ${first}).`);
          else skuLines.set(sku, row.line);
        }
        const barcode = cell(row, barcodeIndex).replace(/\s+/g, "");
        if (barcode) {
          const first = barcodeLines.get(barcode);
          if (first) fail(row.line, "Штрих-код", barcode, `Штрих-код повторяется в файле (строка ${first}).`);
          else barcodeLines.set(barcode, row.line);
        }
      }

      const existing = new Set<string>();
      const variants = new Map<string, string>();
      const skus = [...skuLines.keys()];
      for (let start = 0; start < skus.length; start += IMPORT_SKUS_PER_REQUEST) {
        const result = await lookupImportSkus(skus.slice(start, start + IMPORT_SKUS_PER_REQUEST));
        if (!result.ok) {
          setPageError(result.error);
          setStep(1);
          return;
        }
        result.data.existing.forEach((sku) => existing.add(sku));
        result.data.variants.forEach((item) => variants.set(item.sku, item.productName));
      }

      let creates = 0;
      let updates = 0;
      let skips = 0;
      const writeLines = new Set<number>();
      for (const row of parsed.rows) {
        if (badLines.has(row.line)) continue;
        const sku = cell(row, skuIndex).toUpperCase();
        const known = Boolean(sku) && existing.has(sku);
        const variantOf = sku && !known ? variants.get(sku) : undefined;
        if (variantOf) {
          fail(row.line, "Артикул", sku, `Это артикул варианта товара «${variantOf}». Варианты меняются в карточке товара.`);
          continue;
        }
        if (mode === "update" && !known) {
          if (sku) {
            skips += 1;
            writeLines.add(row.line);
          } else fail(row.line, "Артикул", "", "Нет артикула: непонятно, какой товар обновить.");
          continue;
        }
        if (mode === "create" && known) {
          skips += 1;
          writeLines.add(row.line);
          continue;
        }
        if (!known && !cell(row, nameIndex)) {
          fail(row.line, "Название", "", "Для нового товара нужно название.");
          continue;
        }
        writeLines.add(row.line);
        if (known) updates += 1;
        else creates += 1;
      }

      errors.sort((a, b) => a.row - b.row);
      setCheck({ creates, updates, skips, errorRows: badLines.size, writeLines, errors });
    } catch (error) {
      logAppError("Import check error", error);
      setPageError("Не удалось проверить файл. Попробуйте ещё раз.");
      setStep(1);
    } finally {
      setIsChecking(false);
    }
  }

  async function runWrite() {
    if (!parsed || !check || check.creates + check.updates === 0) return;
    stopRef.current = false;
    const state: WriteState = {
      phase: "running",
      total: check.writeLines.size,
      processed: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      categoriesCreated: 0,
      errors: [...check.errors],
      startedAt: Date.now(),
      message: null,
    };
    const publish = () => setWrite({ ...state, errors: [...state.errors] });
    publish();
    setStep(3);

    let importId: string | null = null;
    const failWith = async (message: string) => {
      state.phase = "failed";
      state.message = message;
      publish();
      if (importId) await finishImport(importId, true);
    };

    try {
      const rowsToWrite = parsed.rows.filter((row) => check.writeLines.has(row.line));

      // 1. Categories the file brings: created now, under the owner's or administrator's permission.
      const resolved: Record<string, string> = { ...decisions };
      const neededKeys = new Set(rowsToWrite.map((row) => categoryPathKey(splitCategoryPath(cell(row, categoryIndex)))));
      const toCreate = fileCategories.filter((item) => decisions[item.key] === NEW_CATEGORY && neededKeys.has(item.key));
      let tree = categories;
      for (let start = 0; start < toCreate.length; start += IMPORT_CATEGORY_PATHS_PER_REQUEST) {
        const batch = toCreate.slice(start, start + IMPORT_CATEGORY_PATHS_PER_REQUEST);
        const created = await createCategoriesFromPaths(batch.map((item) => item.names));
        if (!created.ok) {
          await failWith(created.error);
          return;
        }
        tree = created.data.categories;
        state.categoriesCreated += created.data.created;
      }
      if (toCreate.length > 0) {
        setCategories(tree);
        const byPath = new Map(flattenCategoryTree(tree).map((row) => [categoryPathKey(row.path), row.id]));
        toCreate.forEach((item) => {
          resolved[item.key] = byPath.get(item.key) ?? "";
        });
      }

      // 2. Rows: only the file's columns and only filled cells; rows with an SKU first.
      const payload: ImportProductRow[] = rowsToWrite.map((row) => {
        const values: Partial<Record<ImportColumn, string>> = {};
        for (const { key, index } of productColumns) {
          const value = cell(row, index);
          if (value && key !== "category") values[key] = value;
        }
        const categoryValue = cell(row, categoryIndex);
        const decided = categoryValue ? resolved[categoryPathKey(splitCategoryPath(categoryValue))] : "";
        return {
          rowNumber: row.line,
          values,
          categoryId: decided && decided !== NEW_CATEGORY ? decided : null,
          customValues: fieldColumns
            .map(({ field, index }) => ({ fieldId: field.id, value: cell(row, index) }))
            .filter((item) => item.value),
        };
      });
      const ordered = [...payload.filter((row) => row.values.sku), ...payload.filter((row) => !row.values.sku)];

      const started = await startImport({
        fileName: parsed.name,
        totalRows: parsed.lastLine - 1,
        mode,
        columns: [
          ...productColumns.map(({ key }) => IMPORT_COLUMN_LABELS[key]),
          ...fieldColumns.map(({ field }) => field.name),
        ],
      });
      if (!started.ok) {
        await failWith(started.error);
        return;
      }
      importId = started.data.importId;

      for (const batch of chunkBySize(check.errors, IMPORT_ERRORS_PER_REQUEST, IMPORT_CHARS_PER_REQUEST)) {
        const recorded = await recordImportErrors(importId, batch);
        if (!recorded.ok) {
          await failWith(recorded.error);
          return;
        }
      }

      for (const batch of chunkBySize(ordered, IMPORT_ROWS_PER_REQUEST, IMPORT_CHARS_PER_REQUEST)) {
        if (stopRef.current) break;
        const saved = await importProductsChunk(importId, {
          mode,
          defaultCategoryId: defaultCategoryId || null,
          rows: batch,
        });
        if (!saved.ok) {
          await failWith(saved.error);
          return;
        }
        state.processed += batch.length;
        state.created += saved.data.created;
        state.updated += saved.data.updated;
        state.skipped += saved.data.skipped;
        state.errors.push(...saved.data.errors);
        publish();
      }

      const stopped = stopRef.current;
      const finished = await finishImport(importId, stopped);
      state.errors.sort((a, b) => a.row - b.row);
      state.phase = stopped ? "stopped" : "done";
      if (!finished.ok) state.message = finished.error;
      publish();
    } catch (error) {
      logAppError("Import run error", error);
      await failWith("Связь с сервером прервалась. Записанные строки сохранены — загрузите файл ещё раз, повтор безопасен.");
    }
  }

  async function downloadErrors(errors: ImportErrorItem[]) {
    if (!parsed) return;
    const byLine = new Map<number, string[]>();
    errors.forEach((error) => byLine.set(error.row, [...(byLine.get(error.row) ?? []), `${error.field}: ${error.error}`]));
    const rowsByLine = new Map(parsed.rows.map((row) => [row.line, row]));
    const lines = [...byLine.keys()].sort((a, b) => a - b);
    const blob = await writeWorkbook([
      {
        name: "Строки с ошибками",
        rows: [
          ["Строка", ...parsed.headers, "Что не так"],
          ...lines.map((line) => {
            const row = rowsByLine.get(line);
            return [line, ...parsed.headers.map((_, index) => row?.cells[index] ?? ""), byLine.get(line)!.join("; ")];
          }),
        ],
        widths: [8, ...parsed.headers.map(() => 18), 60],
      },
    ]);
    downloadBlob(blob, `oshibki-importa-${fileDate()}.xlsx`);
  }

  function startOver() {
    setParsed(null);
    setTargets([]);
    setCheck(null);
    setWrite(null);
    setStep(0);
  }

  function goTo(index: number) {
    if (writing || isChecking || index === step) return;
    if (index === PHOTO_STEP || index < step || (index === 1 && parsed)) {
      if (index <= 1) setWrite(null);
      setStep(index);
    }
  }

  return (
    <>
      <PageHeader
        title="Импорт товаров"
        back={{ href: "/dashboard/products", label: "Товары" }}
        description="Товары, цены, остатки и характеристики из Excel или CSV, фото — архивом ZIP."
        hint={
          <>
            <p>
              До {number(MAX_IMPORT_ROWS)} строк и {MAX_IMPORT_FILE_MB} МБ за раз. Товар узнаём по артикулу; меняются только
              колонки из файла, пустая ячейка ничего не стирает.
            </p>
            <p>Шаблон и выгрузка из «Товаров» — в одних колонках: выгрузите, поправьте в Excel и загрузите обратно.</p>
          </>
        }
        action={
          <Button variant="outline" onClick={() => void downloadTemplate()}>
            <Download />
            Шаблон Excel
          </Button>
        }
      />

      {/* One row at every width. Below md a step is its number with one word under it; from md the full name,
          on two lines when it is long. */}
      <div className="mb-4 grid grid-cols-5 gap-1.5">
        {STEPS.map((label, index) => {
          const done = index < step && step !== PHOTO_STEP ? true : index < step && index === 3 && write?.phase === "done";
          const current = index === step;
          const clickable = !writing && !isChecking && !current && (index === PHOTO_STEP || index < step || (index === 1 && Boolean(parsed)));
          return (
            <button
              key={label}
              type="button"
              disabled={!clickable}
              onClick={() => goTo(index)}
              className={cn(
                "flex flex-col items-center gap-1 rounded-lg border bg-white px-1 py-2 text-center text-[11px] leading-tight text-muted-foreground md:flex-row md:gap-2 md:px-3 md:text-left md:text-[13px]",
                done && "border-emerald-200 bg-emerald-50 text-emerald-700",
                current && "border-blue-100 bg-blue-50 font-semibold text-blue-700",
                clickable && "hover:border-blue-200",
              )}
            >
              <span
                className={cn(
                  "flex size-[22px] shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs",
                  done && "bg-white",
                  current && "bg-primary text-white",
                )}
              >
                {done ? <Check className="size-3.5" /> : index + 1}
              </span>
              <span className="md:hidden">{STEPS_SHORT[index]}</span>
              <span className="hidden md:inline">{label}</span>
            </button>
          );
        })}
      </div>

      {pageError ? (
        <div className="mb-4 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{pageError}</div>
      ) : null}

      {step === 0 ? (
        <Card>
          <CardContent className="space-y-4 p-5">
            <input
              ref={inputRef}
              className="hidden"
              type="file"
              accept=".xlsx,.csv"
              onChange={(event) => void chooseFile(event.target.files?.[0])}
            />
            <div
              className="rounded-xl border-[1.5px] border-dashed border-blue-200 bg-blue-50/40 p-8 text-center"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                void chooseFile(event.dataTransfer.files[0]);
              }}
            >
              <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-white text-primary shadow-soft">
                {isReading ? <Loader2 className="size-6 animate-spin" /> : <UploadCloud className="size-6" />}
              </div>
              <h2 className="mt-3 text-sm font-semibold">{isReading ? "Читаем файл…" : "Перетащите файл Excel или CSV сюда"}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                .xlsx или .csv, до {number(MAX_IMPORT_ROWS)} строк и {MAX_IMPORT_FILE_MB} МБ
              </p>
              <Button className="mt-4" type="button" onClick={() => inputRef.current?.click()} disabled={isReading}>
                <FileSpreadsheet />
                Выбрать файл
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <p>
                Колонки как в шаблоне или в выгрузке из{" "}
                <Link href="/dashboard/products" className="text-primary hover:underline">
                  «Товаров»
                </Link>
                ; другие названия сопоставим на следующем шаге.
              </p>
              <Button variant="ghost" size="sm" onClick={() => setStep(PHOTO_STEP)}>
                <Images />
                Только фото — архивом ZIP
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 1 && parsed ? (
        <MappingStep
          parsed={parsed}
          targets={targets}
          fields={fields}
          mode={mode}
          onMode={(value) => {
            setMode(value);
            setCheck(null);
          }}
          onTarget={setTarget}
          fileCategories={fileCategories}
          hasCategoryColumn={categoryIndex >= 0}
          decisions={decisions}
          onDecision={(key, value) => setDecisions((current) => ({ ...current, [key]: value }))}
          canCreateCategories={canCreateCategories}
          categoryOptions={categoryOptions}
          defaultCategoryId={defaultCategoryId}
          onDefaultCategory={setDefaultCategoryId}
          error={mappingError}
          onBack={() => setStep(0)}
          onCheck={() => void runCheck()}
        />
      ) : null}

      {step === 2 ? (
        isChecking || !check ? (
          <Card>
            <CardContent className="flex items-center gap-3 p-5 text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin text-primary" />
              Проверяем строки и сверяем артикулы с каталогом…
            </CardContent>
          </Card>
        ) : (
          <CheckStep
            check={check}
            mode={mode}
            changedColumns={[
              ...productColumns.filter(({ key }) => key !== "sku").map(({ key }) => IMPORT_COLUMN_LABELS[key]),
              ...fieldColumns.map(({ field }) => field.name),
            ]}
            newCategories={fileCategories.filter((item) => decisions[item.key] === NEW_CATEGORY).length}
            onDownloadErrors={() => void downloadErrors(check.errors)}
            onBack={() => setStep(1)}
            onWrite={() => void runWrite()}
          />
        )
      ) : null}

      {step === 3 && write ? (
        <WriteStep
          write={write}
          onStop={() => {
            stopRef.current = true;
          }}
          onDownloadErrors={() => void downloadErrors(write.errors)}
          onPhotos={() => setStep(PHOTO_STEP)}
          onAgain={startOver}
        />
      ) : null}

      {step === PHOTO_STEP ? (
        <>
          <PhotoArchiveImport />
          <div className="mt-4">
            <Button variant="outline" onClick={() => setStep(write && write.phase !== "running" ? 3 : parsed ? 1 : 0)}>
              <ArrowLeft />
              Назад
            </Button>
          </div>
        </>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Step 2: columns, mode and categories
// ---------------------------------------------------------------------------

function MappingStep(props: {
  parsed: ParsedFile;
  targets: string[];
  fields: CustomField[];
  mode: ImportMode;
  onMode: (mode: ImportMode) => void;
  onTarget: (index: number, target: string) => void;
  fileCategories: FileCategory[];
  hasCategoryColumn: boolean;
  decisions: Record<string, string>;
  onDecision: (key: string, value: string) => void;
  canCreateCategories: boolean;
  categoryOptions: Array<{ id: string; label: string; path: string }>;
  defaultCategoryId: string;
  onDefaultCategory: (id: string) => void;
  error: string | null;
  onBack: () => void;
  onCheck: () => void;
}) {
  const { parsed, targets, fields, mode, fileCategories, decisions } = props;
  const mapped = targets.filter(Boolean).length;
  const examples = useMemo(
    () =>
      parsed.headers.map((_, index) => {
        for (const row of parsed.rows.slice(0, EXAMPLE_ROWS)) {
          const value = cell(row, index);
          if (value) return value;
        }
        return "";
      }),
    [parsed],
  );
  const matched = fileCategories.filter((item) => item.matchId).length;
  const tooDeepCount = fileCategories.filter((item) => !item.matchId && item.names.length > MAX_CATEGORY_DEPTH).length;
  const fresh = fileCategories.length - matched - tooDeepCount;
  const ordered = sortedFields(fields);

  return (
    <>
      <Card className="mb-4">
        <CardContent className="space-y-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <FileSpreadsheet className="size-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{parsed.name}</p>
                <p className="text-xs text-muted-foreground">
                  {number(parsed.rows.length)} {plural(parsed.rows.length, "строка", "строки", "строк")} ·{" "}
                  {parsed.headers.length} {plural(parsed.headers.length, "колонка", "колонки", "колонок")} ·{" "}
                  {formatFileSize(parsed.size)}
                </p>
              </div>
            </div>
            {/* On a phone: three equal parts across the card, the names on two lines. */}
            <div
              className="grid w-full grid-cols-3 gap-0.5 rounded-lg bg-slate-100 p-0.5 sm:inline-flex sm:w-auto sm:flex-wrap"
              role="radiogroup"
              aria-label="Что делать с товарами"
            >
              {IMPORT_MODES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={mode === item.value}
                  onClick={() => props.onMode(item.value)}
                  className={cn(
                    "rounded-md px-1.5 py-1.5 text-[13px] leading-tight text-slate-600 transition-colors sm:px-3",
                    mode === item.value ? "bg-white font-semibold text-blue-700 shadow-sm" : "hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>
              {IMPORT_MODES.find((item) => item.value === mode)?.hint} Товар узнаём по артикулу. У найденных товаров меняются
              только колонки из файла — файл «артикул + цена» поменяет только цены; пустая ячейка ничего не стирает.
            </span>
          </p>
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <Card>
          <div className="px-4 pb-2 pt-4">
            <h2 className="text-base font-semibold">Колонки файла</h2>
            <p className="text-sm text-muted-foreground">
              Загружаем {mapped} из {parsed.headers.length} — проверьте, куда идёт каждая
            </p>
          </div>
          <div className="max-h-[560px] overflow-auto">
            {/* Fixed column widths: the «куда» list keeps its width whatever the names and examples are, and the
                table never gets wider than the card. On a phone the example goes under the column's name. */}
            <table className="w-full table-fixed text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium sm:px-4">В файле</th>
                  <th className="w-[58%] px-3 py-2 font-medium sm:w-56 sm:px-4">Куда</th>
                  <th className="hidden px-4 py-2 font-medium md:table-cell">Пример</th>
                </tr>
              </thead>
              <tbody>
                {parsed.headers.map((header, index) => (
                  <tr key={index} className="border-t">
                    <td className="px-3 py-2 sm:px-4" title={header}>
                      <div className="line-clamp-2 break-words font-medium">{header}</div>
                      {examples[index] ? (
                        <div className="truncate text-xs text-muted-foreground md:hidden">{examples[index]}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 sm:px-4">
                      <select
                        aria-label={`Куда загружать колонку «${header}»`}
                        className={cn(selectClassName, "h-9 text-[13px] sm:text-sm", !targets[index] && "bg-slate-50 text-muted-foreground")}
                        value={targets[index] ?? ""}
                        onChange={(event) => props.onTarget(index, event.target.value)}
                      >
                        <option value="">Не загружать</option>
                        <optgroup label="Товар">
                          {IMPORT_COLUMNS.map((column) => (
                            <option key={column.key} value={column.key}>
                              {column.label}
                            </option>
                          ))}
                        </optgroup>
                        {ordered.length > 0 ? (
                          <optgroup label="Характеристики">
                            {ordered.map((field) => (
                              <option key={field.id} value={`field:${field.id}`}>
                                {field.name}
                              </option>
                            ))}
                          </optgroup>
                        ) : null}
                      </select>
                    </td>
                    <td className="hidden truncate px-4 py-2 text-[13px] text-muted-foreground md:table-cell" title={examples[index]}>
                      {examples[index] || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-4">
            <div>
              <h2 className="text-base font-semibold">Категории из файла</h2>
              <p className="text-sm text-muted-foreground">«Техника / Для кухни / Чайники» — путь до трёх уровней</p>
            </div>
            {props.hasCategoryColumn ? (
              fileCategories.length === 0 ? (
                <p className="text-sm text-muted-foreground">В колонке категории пусто.</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {matched > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                        <Check className="size-3" />
                        {matched} {plural(matched, "нашлась", "нашлись", "нашлись")}
                      </span>
                    ) : null}
                    {fresh > 0 ? (
                      <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                        {fresh} {plural(fresh, "новая", "новые", "новых")}
                      </span>
                    ) : null}
                    {tooDeepCount > 0 ? (
                      <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
                        {tooDeepCount} глубже трёх уровней
                      </span>
                    ) : null}
                  </div>
                  <div className="max-h-[360px] divide-y overflow-auto">
                    {fileCategories.map((item) => {
                      const tooDeep = item.names.length > MAX_CATEGORY_DEPTH;
                      return (
                        // On a phone the choice goes under the path, at full width.
                        <div key={item.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm sm:flex-nowrap">
                          <div className="min-w-0 flex-1">
                            <p className="line-clamp-2 break-words" title={item.label}>
                              {item.label}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {tooDeep ? "больше трёх уровней" : item.matchId ? "нашлась" : "новая"} · {number(item.rows)}{" "}
                              {plural(item.rows, "товар", "товара", "товаров")}
                            </p>
                          </div>
                          {item.matchId ? (
                            <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">Есть</span>
                          ) : (
                            <div className="relative w-full shrink-0 sm:w-52">
                              <select
                                aria-label={`Категория для «${item.label}»`}
                                className={cn(selectClassName, "h-9 appearance-none text-[13px] sm:h-8")}
                                value={decisions[item.key] ?? ""}
                                onChange={(event) => props.onDecision(item.key, event.target.value)}
                              >
                                {props.canCreateCategories && !tooDeep ? <option value={NEW_CATEGORY}>Создать новую</option> : null}
                                <option value="">Не менять категорию</option>
                                {props.categoryOptions.map((option) => (
                                  <option key={option.id} value={option.id}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                              <ChevronDown className="pointer-events-none absolute right-2 top-2.5 size-4 text-muted-foreground sm:top-2" />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                    <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    {props.canCreateCategories
                      ? "Новые категории создаются при записи. Можно вместо этого выбрать существующую — например, если в файле опечатка."
                      : "Новые категории создаёт владелец или администратор. Выберите существующую или оставьте как есть."}
                  </p>
                </>
              )
            ) : (
              <p className="text-sm text-muted-foreground">В файле нет колонки категории.</p>
            )}
            <label className={cn("block space-y-1 border-t pt-3 text-sm", mode === "update" && "hidden")}>
              <span className="text-muted-foreground">Новым товарам, у которых в файле нет категории</span>
              <select
                className={cn(selectClassName, "h-9")}
                value={props.defaultCategoryId}
                onChange={(event) => props.onDefaultCategory(event.target.value)}
              >
                <option value="">Без категории</option>
                {props.categoryOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </CardContent>
        </Card>
      </div>

      {props.error ? <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{props.error}</p> : null}
      {/* A phone: the main button on top at full width, «Назад» under it — side by side they do not fit. */}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={props.onBack}>
          <ArrowLeft />
          Назад
        </Button>
        <Button onClick={props.onCheck}>
          Проверить {number(parsed.rows.length)} {plural(parsed.rows.length, "строку", "строки", "строк")}
        </Button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Step 3: what will happen
// ---------------------------------------------------------------------------

function CheckStep(props: {
  check: CheckResult;
  mode: ImportMode;
  changedColumns: string[];
  newCategories: number;
  onDownloadErrors: () => void;
  onBack: () => void;
  onWrite: () => void;
}) {
  const { check } = props;
  const toWrite = check.creates + check.updates;
  const skipHint =
    props.mode === "update" ? "артикулов нет в каталоге" : props.mode === "create" ? "уже есть в каталоге" : "";

  return (
    <>
      <Card className="mb-4">
        <CardContent className="space-y-3 p-4">
          <h2 className="text-base font-semibold">Что будет</h2>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <Stat value={check.creates} label="новых товаров" tone="text-emerald-600" />
            <Stat value={check.updates} label="обновим" tone="text-blue-600" />
            <Stat value={check.skips} label={skipHint ? `пропустим: ${skipHint}` : "пропустим"} tone="text-slate-700" />
            <Stat value={check.errorRows} label="строк с ошибками" tone={check.errorRows ? "text-red-700" : "text-slate-700"} />
          </div>
          <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>
              {check.updates > 0
                ? `У найденных товаров поменяется: ${props.changedColumns.join(", ") || "ничего"}. Пустые ячейки ничего не меняют.`
                : "Пустые ячейки ничего не меняют."}
              {props.newCategories > 0 ? ` Новых категорий из файла: ${props.newCategories} — создадим при записи.` : ""}
            </span>
          </p>
        </CardContent>
      </Card>

      {check.errors.length > 0 ? <ErrorsCard errors={check.errors} onDownload={props.onDownloadErrors} /> : null}

      {/* A phone: the main button on top at full width, «Назад» under it — side by side they do not fit. */}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={props.onBack}>
          <ArrowLeft />
          Назад
        </Button>
        <Button disabled={toWrite === 0} onClick={props.onWrite}>
          <Play />
          Записать {number(toWrite)} {plural(toWrite, "строку", "строки", "строк")}
          {check.errorRows > 0 && toWrite > 0 ? " без ошибок" : ""}
        </Button>
      </div>
    </>
  );
}

function Stat({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="rounded-lg border px-3 py-2.5">
      <p className={cn("whitespace-nowrap text-2xl font-semibold", tone)}>{number(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 4: writing, then the result
// ---------------------------------------------------------------------------

function WriteStep(props: {
  write: WriteState;
  onStop: () => void;
  onDownloadErrors: () => void;
  onPhotos: () => void;
  onAgain: () => void;
}) {
  const { write } = props;
  const running = write.phase === "running";
  const percent = write.total ? Math.round((write.processed / write.total) * 100) : 0;
  const elapsed = (Date.now() - write.startedAt) / 1000;
  const left = write.processed > 0 ? (elapsed / write.processed) * (write.total - write.processed) : null;
  const leftText =
    left === null ? "Считаем время…" : left < 60 ? "Осталось меньше минуты" : `Осталось около ${Math.round(left / 60)} мин`;
  const title =
    write.phase === "running"
      ? "Записываем товары"
      : write.phase === "done"
        ? "Готово"
        : write.phase === "stopped"
          ? "Остановлено"
          : "Запись прервалась";

  return (
    <>
      <Card className="mb-4">
        <CardContent className="space-y-3 p-4">
          <div>
            <h2 className="text-base font-semibold">{title}</h2>
            <p className="text-sm text-muted-foreground">
              {running
                ? "Можно работать в других вкладках — только не закрывайте эту."
                : write.phase === "stopped"
                  ? "Записанные строки сохранены. Остальное можно дописать, загрузив файл ещё раз."
                  : write.phase === "failed"
                    ? (write.message ?? "Не удалось записать товары.")
                    : "Товары записаны. Действие — в журнале."}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <Stat value={write.processed} label={`из ${number(write.total)} строк`} tone="text-foreground" />
            <Stat value={write.created} label="создано" tone="text-emerald-600" />
            <Stat value={write.updated} label="обновлено" tone="text-blue-600" />
            <Stat
              value={new Set(write.errors.map((error) => error.row)).size}
              label="строк с ошибками"
              tone={write.errors.length ? "text-red-700" : "text-slate-700"}
            />
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-blue-400 transition-all"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {[
                running ? leftText : null,
                write.skipped > 0 ? `пропущено ${number(write.skipped)}` : null,
                write.categoriesCreated > 0 ? `${plural(write.categoriesCreated, "создана", "созданы", "создано")} ${write.categoriesCreated} ${plural(write.categoriesCreated, "категория", "категории", "категорий")}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {running ? (
              <Button variant="outline" size="sm" onClick={props.onStop}>
                <Square />
                Остановить
              </Button>
            ) : (
              // A phone: the two plain buttons share a row, the main one takes the next.
              <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
                <Button variant="outline" size="sm" onClick={props.onAgain}>
                  Новый импорт
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <Link href="/dashboard/products">К товарам</Link>
                </Button>
                <Button size="sm" className="col-span-2" onClick={props.onPhotos}>
                  <Images />
                  Загрузить фото архивом
                </Button>
              </div>
            )}
          </div>
          {write.phase === "done" && write.message ? <p className="text-sm text-red-700">{write.message}</p> : null}
        </CardContent>
      </Card>
      {write.errors.length > 0 ? <ErrorsCard errors={write.errors} onDownload={props.onDownloadErrors} /> : null}
    </>
  );
}

function ErrorsCard({ errors, onDownload }: { errors: ImportErrorItem[]; onDownload: () => void }) {
  return (
    <Card>
      <CardContent className="space-y-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Ошибки</h2>
          <Button variant="outline" size="sm" onClick={onDownload}>
            <Download />
            Скачать строки с ошибками
          </Button>
        </div>
        <div className="max-h-[420px] overflow-auto rounded-lg border">
          {/* Below md the column and its value go above the message, so the table fits a phone. */}
          <table className="w-full text-sm md:min-w-[640px]">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="w-16 px-3 py-2 font-medium md:w-20">Строка</th>
                <th className="hidden w-40 px-3 py-2 font-medium md:table-cell">Колонка</th>
                <th className="hidden w-48 px-3 py-2 font-medium md:table-cell">Значение</th>
                <th className="px-3 py-2 font-medium">Что не так</th>
              </tr>
            </thead>
            <tbody>
              {errors.slice(0, ERRORS_SHOWN).map((error, index) => (
                <tr key={`${error.row}-${index}`} className="border-t">
                  <td className="px-3 py-2 align-top">{number(error.row)}</td>
                  <td className="hidden px-3 py-2 align-top md:table-cell">{error.field}</td>
                  <td className="hidden max-w-48 truncate px-3 py-2 align-top text-muted-foreground md:table-cell" title={error.value}>
                    {error.value || "пусто"}
                  </td>
                  <td className="px-3 py-2 text-red-700">
                    <div className="break-words text-xs text-muted-foreground md:hidden">
                      <span className="font-medium text-foreground">{error.field}</span>: {error.value || "пусто"}
                    </div>
                    {error.error}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
          {errors.length > ERRORS_SHOWN ? `Показаны первые ${ERRORS_SHOWN} из ${number(errors.length)}. ` : ""}В скачанном файле
          только строки с ошибками и колонка «Что не так». Исправьте и загрузите его снова.
        </p>
      </CardContent>
    </Card>
  );
}
