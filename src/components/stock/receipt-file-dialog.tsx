"use client";

import { useEffect, useRef, useState } from "react";
import { Check, FileSpreadsheet, Loader2, Upload, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { selectClassName } from "@/components/ui/select-style";
import { formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { matchStockCodes, type StockCodeHit } from "@/modules/stock/documents.actions";
import type { StockVariantHit } from "@/modules/stock/types";

/** One line the file gives the receipt: the variant, how many the invoice says, the purchase price. */
export type FileLine = { hit: StockVariantHit; quantity: number; price: number | null };

/** As many lines as a document may have. */
const MAX_ROWS = 2000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PREVIEW_ROWS = 8;
const NONE = -1;

type Mapping = { sku: number; barcode: number; quantity: number; price: number };
const EMPTY_MAPPING: Mapping = { sku: NONE, barcode: NONE, quantity: NONE, price: NONE };

type Table = { name: string; rows: string[][] };

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

// ---------------------------------------------------------------------------
// Reading the supplier's columns
// ---------------------------------------------------------------------------

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/g, " ")
    .trim();

/** Column titles of supplier invoices; the barcode goes first — «Штрих-код» also has «код» in it. */
const TITLE_PATTERNS: Array<[keyof Mapping, RegExp]> = [
  ["barcode", /штрих|barcode|\bean\b|^шк$|^ш к$/],
  ["sku", /артикул|^арт\b|\bsku\b|^код\b|код товара|vendor code|article/],
  ["quantity", /^кол\b|^кол во|количеств|\bqty\b|quantity|^шт\b/],
  ["price", /цена|price/],
];

function titleKind(title: string): keyof Mapping | null {
  const text = normalize(title);
  if (!text) return null;
  for (const [kind, pattern] of TITLE_PATTERNS) if (pattern.test(text)) return kind;
  return null;
}

/** The first of the top rows that names a code column and a quantity column. */
function findHeader(rows: string[][]): { header: number; mapping: Mapping } | null {
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const mapping = { ...EMPTY_MAPPING };
    (rows[index] ?? []).forEach((cell, column) => {
      const kind = titleKind(cell);
      if (kind && mapping[kind] === NONE) mapping[kind] = column;
    });
    if ((mapping.sku !== NONE || mapping.barcode !== NONE) && mapping.quantity !== NONE) return { header: index, mapping };
  }
  return null;
}

/** "1 800,50" → 1800.5; null when it is not a number ≥ 0. */
function parseNumber(text: string | undefined, decimals: number): number | null {
  const clean = (text ?? "").replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^\d*\.?\d+$/.test(clean)) return null;
  const value = Number(clean);
  if (!Number.isFinite(value) || value >= 1e11) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Rows without titles (pasted from the middle of a sheet): guess the columns by what is in them. */
function guessByContent(rows: string[][]): Mapping {
  const mapping = { ...EMPTY_MAPPING };
  const sample = rows.filter((row) => row.some((cell) => cell.trim())).slice(0, 20);
  const width = Math.max(0, ...sample.map((row) => row.length));
  let textColumn = NONE;
  for (let column = 0; column < width; column += 1) {
    const values = sample.map((row) => (row[column] ?? "").trim()).filter(Boolean);
    if (values.length === 0) continue;
    if (values.every((value) => /^\d{8,14}$/.test(value))) {
      if (mapping.barcode === NONE) mapping.barcode = column;
    } else if (values.every((value) => parseNumber(value, 3) !== null)) {
      if (mapping.quantity === NONE) mapping.quantity = column;
      else if (mapping.price === NONE) mapping.price = column;
    } else if (mapping.sku === NONE && values.every((value) => !/\s/.test(value))) {
      mapping.sku = column;
    } else if (textColumn === NONE) {
      textColumn = column;
    }
  }
  if (mapping.sku === NONE && mapping.barcode === NONE) mapping.sku = textColumn;
  return mapping;
}

function columnLetter(index: number) {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

const nonEmpty = (row: string[]) => row.some((cell) => cell.trim() !== "");

/** plural(5, ["строку", "строки", "строк"]) → "строк". */
function plural(count: number, [one, few, many]: [string, string, string]) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

type Processed = {
  /** Row number as in Excel (or in the pasted text). */
  row: number;
  cells: string[];
  code: string;
  /** undefined — still looking it up. */
  hit: StockCodeHit | null | undefined;
  quantity: number | null;
  price: number | null;
  problem: string | null;
};

export function ReceiptFileDialog({
  warehouseId,
  canSeeCost,
  onAdd,
  onClose,
}: {
  warehouseId: string;
  canSeeCost: boolean;
  /** Puts the lines in the receipt; returns a problem to show instead of closing. */
  onAdd: (lines: FileLine[], countLater: boolean) => string | null;
  onClose: () => void;
}) {
  const [table, setTable] = useState<Table | null>(null);
  const [header, setHeader] = useState(NONE);
  const [mapping, setMapping] = useState<Mapping>(EMPTY_MAPPING);
  const [cache, setCache] = useState<Map<string, StockCodeHit | null>>(() => new Map());
  const [countLater, setCountLater] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  function takeRows(name: string, rows: string[][]) {
    const found = findHeader(rows);
    const start = found ? found.header + 1 : 0;
    const count = rows.slice(start).filter(nonEmpty).length;
    if (count === 0) return setError("В файле не нашли строк с товарами.");
    if (count > MAX_ROWS) return setError(`В файле ${count} строк — за раз можно до ${MAX_ROWS}. Разделите файл на части.`);
    setError(null);
    setTable({ name, rows });
    setHeader(found ? found.header : NONE);
    setMapping(found ? found.mapping : guessByContent(rows));
  }

  async function readFile(file: File) {
    setError(null);
    if (!/\.(xlsx|csv)$/i.test(file.name)) return setError("Нужен файл .xlsx или .csv. Старый .xls откройте в Excel и сохраните как .xlsx.");
    if (file.size > MAX_FILE_BYTES) return setError("Файл больше 10 МБ.");
    setReading(true);
    try {
      const { readTableFile } = await import("@/components/import/import-files");
      takeRows(file.name, await readTableFile(file));
    } catch (problem) {
      console.error(problem);
      setError("Не получилось прочитать файл. Откройте его в Excel, сохраните как .xlsx и попробуйте ещё раз.");
    } finally {
      setReading(false);
    }
  }

  function readPasted(text: string) {
    const rows = text
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.split("\t").map((cell) => cell.trim()))
      .filter(nonEmpty);
    if (rows.length === 0) return;
    takeRows("Строки из буфера обмена", rows);
  }

  // --- the rows as the receipt will get them --------------------------------
  const cell = (cells: string[], column: number) => (column === NONE ? "" : (cells[column] ?? "").trim());
  const codesOf = (cells: string[]) => [cell(cells, mapping.sku), cell(cells, mapping.barcode)].filter((code) => code && code.length <= 100);

  const processed: Processed[] = [];
  if (table) {
    table.rows.forEach((cells, index) => {
      if (index <= header || !nonEmpty(cells)) return;
      const codes = codesOf(cells);
      if (codes.length === 0) return; // «Итого» and other rows without a code
      let hit: StockCodeHit | null | undefined = null;
      for (const code of codes) {
        const known = cache.get(code);
        if (known) {
          hit = known;
          break;
        }
        if (known === undefined) hit = undefined;
      }
      const quantity = mapping.quantity === NONE ? null : parseNumber(cell(cells, mapping.quantity), 3);
      const price = canSeeCost && mapping.price !== NONE ? parseNumber(cell(cells, mapping.price), 2) : null;
      let problem: string | null = null;
      if (hit === null) problem = "Не нашли в каталоге";
      else if (quantity === null || quantity <= 0) problem = "Нет количества";
      processed.push({ row: index + 1, cells, code: codes[0], hit, quantity, price, problem });
    });
  }
  const ready = processed.filter((item) => item.hit && !item.problem);
  const problems = processed.filter((item) => item.problem);
  const pending = processed.filter((item) => item.hit === undefined).length;

  // Look up the codes not asked about yet (once per code; a new column asks only about its new codes).
  const missingKey = table
    ? [...new Set(processed.flatMap((item) => codesOf(item.cells)).filter((code) => !cache.has(code)))].join("\n")
    : "";
  useEffect(() => {
    if (!missingKey) return;
    const codes = missingKey.split("\n");
    let cancelled = false;
    void matchStockCodes(codes, warehouseId).then((result) => {
      if (cancelled) return;
      if (!result.ok) return setError(result.error);
      setCache((current) => {
        const next = new Map(current);
        for (const code of codes) if (!next.has(code)) next.set(code, null);
        for (const hit of result.data) next.set(hit.code, hit);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [missingKey, warehouseId]);

  const width = table ? Math.max(0, ...table.rows.slice(0, 60).map((row) => row.length)) : 0;
  const titles = Array.from({ length: width }, (_, column) => {
    const title = header === NONE ? "" : (table?.rows[header]?.[column] ?? "").trim();
    const sample = table?.rows.slice(header + 1).find((row) => (row[column] ?? "").trim())?.[column]?.trim() ?? "";
    const text = title || (sample ? `«${sample}»` : "");
    return `${columnLetter(column)}${text ? ` — ${text.length > 28 ? `${text.slice(0, 27)}…` : text}` : ""}`;
  });

  function select(key: keyof Mapping, label: string, optional: string) {
    return (
      <label className="min-w-0 space-y-1">
        <span className="block text-xs font-medium text-muted-foreground">{label}</span>
        <select
          className={cn(selectClassName, "max-sm:pr-2")}
          value={mapping[key]}
          onChange={(event) => setMapping((current) => ({ ...current, [key]: Number(event.target.value) }))}
          aria-label={label}
        >
          <option value={NONE}>{optional}</option>
          {titles.map((title, column) => (
            <option key={column} value={column}>
              {title}
            </option>
          ))}
        </select>
      </label>
    );
  }

  async function downloadProblems() {
    if (!table) return;
    try {
      const { downloadBlob, fileDate, writeWorkbook } = await import("@/components/import/import-files");
      const head = header === NONE ? titles.map((_, column) => columnLetter(column)) : Array.from({ length: width }, (_, column) => table.rows[header]?.[column] ?? "");
      const rows = [
        ["Строка", ...head, "Почему"],
        ...problems.map((item) => [item.row, ...Array.from({ length: width }, (_, column) => item.cells[column] ?? ""), item.problem ?? ""]),
      ];
      downloadBlob(await writeWorkbook([{ name: "Не нашли", rows }]), `ne-nashli-${fileDate()}.xlsx`);
    } catch (problem) {
      console.error(problem);
      setError("Не получилось сделать файл. Попробуйте ещё раз.");
    }
  }

  function add() {
    if (ready.length === 0 || pending > 0) return;
    const problem = onAdd(
      ready.map((item) => ({ hit: item.hit!, quantity: item.quantity!, price: item.price })),
      countLater,
    );
    if (problem) setError(problem);
  }

  const noCode = table && mapping.sku === NONE && mapping.barcode === NONE;
  const noQuantity = table && mapping.quantity === NONE;
  const busy = reading || pending > 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-3xl"
        onPaste={(event) => {
          const target = event.target as HTMLElement;
          if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") return;
          const text = event.clipboardData.getData("text");
          if (text.trim()) {
            event.preventDefault();
            readPasted(text);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <FileSpreadsheet className="size-5 text-primary" />
            Строки из Excel
          </DialogTitle>
          <DialogDescription>Накладная поставщика в Excel или CSV — строки сами встанут в приёмку.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {table ? (
            <div className="flex items-center gap-3 rounded-lg border border-primary/20 bg-primary/5 px-3 py-3 sm:px-4">
              <FileSpreadsheet className="size-7 shrink-0 text-primary max-sm:hidden" />
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 font-medium [overflow-wrap:anywhere] sm:block sm:truncate">{table.name}</div>
                <div className="text-xs text-muted-foreground">
                  {processed.length} {plural(processed.length, ["строка", "строки", "строк"])} с товаром
                  {header !== NONE ? ` · заголовки в строке ${header + 1}` : " · без заголовков"}
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={reading}>
                Другой файл
              </Button>
            </div>
          ) : (
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files[0];
                if (file) void readFile(file);
              }}
              className={cn(
                "space-y-3 rounded-xl border-2 border-dashed px-5 py-6 text-center",
                dragging ? "border-primary bg-primary/5" : "border-blue-200 bg-blue-50/40",
              )}
            >
              <Upload className="mx-auto size-7 text-primary" />
              <div>
                <Button onClick={() => fileInput.current?.click()} disabled={reading}>
                  {reading ? <Loader2 className="animate-spin" /> : null}
                  Выбрать файл
                </Button>
                <p className="mt-2 text-sm text-muted-foreground">.xlsx или .csv, до {MAX_ROWS} строк. Можно перетащить файл сюда.</p>
              </div>
              <textarea
                rows={2}
                placeholder="…или вставьте сюда строки, скопированные из Excel (Ctrl+V)"
                onPaste={(event) => {
                  const text = event.clipboardData.getData("text");
                  if (text.trim()) {
                    event.preventDefault();
                    readPasted(text);
                  }
                }}
                className="w-full resize-none rounded-md border border-input bg-white px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                aria-label="Вставить строки из Excel"
              />
            </div>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.csv"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void readFile(file);
            }}
          />

          {error ? (
            <div role="alert" className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          ) : null}

          {table ? (
            <>
              <div className={cn("grid grid-cols-2 gap-3", canSeeCost ? "sm:grid-cols-4" : "sm:grid-cols-3")}>
                {select("sku", "Артикул", "— нет —")}
                {select("barcode", "Штрих-код", "— нет —")}
                {select("quantity", "Количество", "— выберите —")}
                {canSeeCost ? select("price", "Цена закупки", "— без цены —") : null}
              </div>
              {header === NONE ? (
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input type="checkbox" className="size-4 accent-[hsl(var(--primary))]" checked={false} onChange={() => setHeader(0)} />
                  Первая строка — заголовки
                </label>
              ) : header === 0 && !findHeader(table.rows) ? (
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input type="checkbox" className="size-4 accent-[hsl(var(--primary))]" checked onChange={() => setHeader(NONE)} />
                  Первая строка — заголовки
                </label>
              ) : null}
              {noCode || noQuantity ? (
                <p className="text-sm text-amber-700">
                  {noCode ? "Выберите колонку с артикулом или штрих-кодом — по ним узнаём товар." : "Выберите колонку с количеством."}
                </p>
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {/* On a phone the code from the file goes under the found item: three columns fit, four do not. */}
                        <th className="hidden px-3 py-2 sm:table-cell">Из файла</th>
                        <th className="px-3 py-2">Нашли в каталоге</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">Кол-во</th>
                        {canSeeCost && mapping.price !== NONE ? <th className="px-3 py-2 text-right">Цена</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {processed.slice(0, PREVIEW_ROWS).map((item) => (
                        <tr key={item.row} className="border-b last:border-b-0">
                          <td className="hidden px-3 py-2 font-mono text-xs sm:table-cell">{item.code}</td>
                          <td className="px-3 py-2">
                            <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">{item.code}</span>
                            {item.hit === undefined ? (
                              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                <Loader2 className="size-3.5 animate-spin" />
                                ищем…
                              </span>
                            ) : item.hit && !item.problem ? (
                              <span>
                                <Check className="mr-1 inline size-4 text-emerald-600" />
                                {item.hit.productName}
                                {item.hit.variantTitle ? ` · ${item.hit.variantTitle}` : ""}
                                {item.hit.byBarcode ? <span className="text-muted-foreground"> (по штрих-коду)</span> : null}
                              </span>
                            ) : (
                              <span className="text-red-600">
                                <X className="mr-1 inline size-4" />
                                {item.problem} — строку пропустим
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">{item.quantity === null ? "—" : quantityFormat.format(item.quantity)}</td>
                          {canSeeCost && mapping.price !== NONE ? (
                            <td className="px-3 py-2 text-right tabular-nums">{item.price === null ? "—" : formatAmount(item.price)}</td>
                          ) : null}
                        </tr>
                      ))}
                      {processed.length > PREVIEW_ROWS ? (
                        <tr>
                          <td colSpan={4} className="px-3 py-2 text-center text-xs text-muted-foreground">
                            …ещё {processed.length - PREVIEW_ROWS}
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    [false, "Принято = по накладной", "Не пересчитываете: всё пришло как в файле. Расхождения поправите в строках."],
                    [true, "Пересчитаю сканером", "«По накладной» из файла, «Принято» = 0. Каждый скан — +1."],
                  ] as const
                ).map(([value, label, text]) => (
                  <label
                    key={label}
                    className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm", countLater === value && "border-primary/40 bg-primary/5")}
                  >
                    <input
                      type="radio"
                      name="count-later"
                      className="mt-1 accent-[hsl(var(--primary))]"
                      checked={countLater === value}
                      onChange={() => setCountLater(value)}
                    />
                    <span>
                      <b className="font-semibold">{label}</b>
                      <span className="block text-xs text-muted-foreground">{text}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Если товар уже есть в приёмке, количество прибавится к его строке.</p>
            </>
          ) : null}
        </DialogBody>
        <DialogFooter className="items-center justify-between">
          <div className="text-sm">
            {table && !noCode && !noQuantity ? (
              <>
                Найдено <b>{ready.length}</b> из <b>{processed.length}</b>
                {problems.length > 0 ? (
                  <>
                    {" · "}
                    <span className="text-red-600">не нашли или без количества: {problems.length}</span>{" "}
                    <button type="button" onClick={() => void downloadProblems()} className="text-primary hover:underline">
                      скачать список
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              Отмена
            </Button>
            <Button onClick={add} disabled={!table || busy || ready.length === 0 || Boolean(noCode || noQuantity)}>
              {busy && table ? <Loader2 className="animate-spin" /> : null}
              Добавить {ready.length > 0 ? `${ready.length} ${plural(ready.length, ["строку", "строки", "строк"])}` : "строки"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
