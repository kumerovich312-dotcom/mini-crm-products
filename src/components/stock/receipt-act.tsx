"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";

import { PrintHead, PrintMeta, PrintOption, PrintPage, PrintSignatures, printDate, printDateTime } from "@/components/stock/print-parts";
import { Button } from "@/components/ui/button";
import { currencyLabel, formatAmount } from "@/lib/money";
import type { DocumentPrintData } from "@/modules/stock/documents.actions";
import { documentNumber, type StockDocumentLine } from "@/modules/stock/types";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const fq = (value: number) => quantityFormat.format(value);
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const signedMoney = (value: number) => {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${formatAmount(rounded)}` : rounded < 0 ? `−${formatAmount(-rounded)}` : "0";
};

type ActRow = {
  line: StockDocumentLine;
  /** null — the item is not in the supplier's invoice. */
  expected: number | null;
  quantity: number;
  defect: number;
  /** Accepted for sale: received minus defects. */
  good: number;
  short: number;
  extra: number;
  notes: string[];
  /** Pieces for sale against the invoice: −2 short, +1 extra. */
  diff: number;
  /** diff at the purchase price; null without a price or the cost right. */
  amount: number | null;
};

function actRow(line: StockDocumentLine): ActRow {
  const expected = line.expected;
  const quantity = line.quantity ?? 0;
  const defect = line.defect;
  const good = round3(quantity - defect);
  const short = expected === null ? 0 : round3(Math.max(expected - quantity, 0));
  const extra = expected === null ? quantity : round3(Math.max(quantity - expected, 0));
  const notes: string[] = [];
  if (expected === null) {
    if (quantity > 0) notes.push("Нет в накладной");
  } else if (short > 0) notes.push(`Недостача ${fq(short)}`);
  else if (extra > 0) notes.push(`Лишнее ${fq(extra)}`);
  if (defect > 0) notes.push(`Брак ${fq(defect)}`);
  const diff = round3(good - (expected ?? 0));
  return { line, expected, quantity, defect, good, short, extra, notes, diff, amount: line.price === null ? null : diff * line.price };
}

type Sum = { quantity: number; amount: number; unknown: boolean };
const emptySum = (): Sum => ({ quantity: 0, amount: 0, unknown: false });
function add(sum: Sum, quantity: number, price: number | null) {
  if (quantity === 0) return;
  sum.quantity = round3(sum.quantity + quantity);
  if (price === null) sum.unknown = true;
  else sum.amount += quantity * price;
}

/**
 * «Акт о расхождении при приёмке» for the supplier: shortages, extra pieces, items not in the invoice
 * and defects of one receipt. Defects are never put on stock — they go back to the supplier with this act.
 */
export function ReceiptAct({ data, printedAt }: { data: DocumentPrintData; printedAt: string }) {
  const doc = data.document;
  const number = documentNumber(doc.kind, doc.number);
  const unit = currencyLabel(data.currency);
  const withMoney = data.canSeeCost;
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = doc.lines.map(actRow);
  const withDiff = rows.filter((row) => row.notes.length > 0);
  const shown = onlyDiff ? withDiff : rows;

  const short = emptySum();
  const defect = emptySum();
  const extra = emptySum();
  const invoice = emptySum();
  const accepted = emptySum();
  for (const row of rows) {
    const price = row.line.price;
    add(short, row.short, price);
    add(defect, row.defect, price);
    add(extra, row.extra, price);
    if (row.expected !== null) add(invoice, row.expected, price);
    add(accepted, row.good, price);
  }
  const money = (sum: Sum) =>
    withMoney && sum.quantity > 0 ? ` · ${formatAmount(Math.round(sum.amount))} ${unit}${sum.unknown ? " (часть без цены)" : ""}` : "";
  const receiver = doc.postedByName ?? doc.createdByName;
  const columns = withMoney ? 9 : 7;

  async function downloadExcel() {
    setBusy(true);
    setError(null);
    try {
      const { downloadBlob, writeWorkbook } = await import("@/components/import/import-files");
      const head = ["№", "Товар", "Артикул", "Штрих-код", "По накладной", "Принято", "Брак", "Расхождение"];
      const table: Array<Array<string | number>> = [
        [`Акт о расхождении при приёмке ${number} от ${printDate(doc.docDate)}`],
        ["Организация", data.companyName],
        ["Поставщик", doc.supplier ?? ""],
        ["Накладная поставщика", doc.supplierDoc ?? ""],
        ["Принято на", data.warehouseName],
        ["Принял", receiver],
        [],
        withMoney ? [...head, `Цена, ${unit}`, `Сумма, ${unit}`] : head,
        ...shown.map((row, index) => {
          const cells: Array<string | number> = [
            index + 1,
            `${row.line.productName}${row.line.variantTitle ? ` · ${row.line.variantTitle}` : ""}`,
            row.line.sku,
            row.line.barcode ?? "",
            row.expected ?? "",
            row.quantity,
            row.defect || "",
            row.notes.join(", "),
          ];
          if (withMoney) cells.push(row.line.price ?? "", row.amount === null ? "" : Math.round(row.amount * 100) / 100);
          return cells;
        }),
        [],
        ["Недостача, шт", short.quantity, ...(withMoney ? ["Сумма", Math.round(short.amount * 100) / 100] : [])],
        ["Брак (не принят в продажу), шт", defect.quantity, ...(withMoney ? ["Сумма", Math.round(defect.amount * 100) / 100] : [])],
        ["Лишнее и не из накладной, шт", extra.quantity, ...(withMoney ? ["Сумма", Math.round(extra.amount * 100) / 100] : [])],
        ["По накладной, шт", invoice.quantity, ...(withMoney ? ["Сумма", Math.round(invoice.amount * 100) / 100] : [])],
        ["Принято в продажу, шт", accepted.quantity, ...(withMoney ? ["Сумма", Math.round(accepted.amount * 100) / 100] : [])],
      ];
      const widths = withMoney ? [6, 46, 16, 16, 13, 10, 8, 26, 12, 14] : [6, 46, 16, 16, 13, 10, 8, 26];
      downloadBlob(await writeWorkbook([{ name: "Акт", rows: table, widths }]), `akt-rashozhdeniya-${doc.number}.xlsx`);
    } catch (problem) {
      console.error(problem);
      setError("Не получилось сделать файл. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PrintPage
      back={{ href: `/dashboard/stock/documents/${doc.id}`, label: `Приёмка ${number}` }}
      options={
        <>
          <PrintOption checked={onlyDiff} onChange={setOnlyDiff} label="Только строки с расхождением" />
          {error ? <span className="text-sm text-red-600">{error}</span> : null}
        </>
      }
      actions={
        <Button variant="outline" onClick={() => void downloadExcel()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Download />}
          Скачать Excel
        </Button>
      }
    >
      <PrintHead
        title="Акт о расхождении при приёмке"
        subtitle={`к приёмке ${number} от ${printDate(doc.docDate)}${doc.status === "draft" ? " (ещё не проведена)" : ""}`}
        right={
          <>
            {data.companyName}
            <br />
            {printDateTime(printedAt)}
          </>
        }
      />
      <PrintMeta
        items={[
          ["Поставщик", doc.supplier ?? "—"],
          ["Накладная поставщика", doc.supplierDoc ?? "—"],
          ["Принято на", data.warehouseName],
          ["Принял", receiver],
        ]}
      />
      <table>
        <thead>
          <tr>
            <th style={{ width: 28 }}>№</th>
            <th>Товар</th>
            <th style={{ width: 92 }}>Артикул</th>
            <th className="num" style={{ width: 56 }}>
              По накл.
            </th>
            <th className="num" style={{ width: 56 }}>
              Принято
            </th>
            <th className="num" style={{ width: 44 }}>
              Брак
            </th>
            <th style={{ width: 112 }}>Расхождение</th>
            {withMoney ? (
              <th className="num" style={{ width: 64 }}>
                Цена
              </th>
            ) : null}
            {withMoney ? (
              <th className="num" style={{ width: 76 }}>
                Сумма
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 ? (
            <tr>
              <td colSpan={columns} className="py-4 text-center text-slate-500">
                {rows.length === 0 ? "В приёмке нет строк." : "Расхождений с накладной нет."}
              </td>
            </tr>
          ) : null}
          {shown.map((row, index) => (
            <tr key={row.line.variantId}>
              <td className="text-slate-500">{index + 1}</td>
              <td>
                {row.line.productName}
                {row.line.variantTitle ? ` · ${row.line.variantTitle}` : ""}
              </td>
              <td className="mono">{row.line.sku}</td>
              <td className="num">{row.expected === null ? "—" : fq(row.expected)}</td>
              <td className="num">{fq(row.quantity)}</td>
              <td className="num">{row.defect > 0 ? fq(row.defect) : ""}</td>
              <td>{row.notes.join(", ")}</td>
              {withMoney ? <td className="num">{row.line.price === null ? "—" : formatAmount(row.line.price)}</td> : null}
              {withMoney ? <td className="num">{row.amount === null ? "—" : signedMoney(row.amount)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>

      <table className="ml-auto mt-3" style={{ width: 380 }}>
        <tbody>
          <SumRow label="Недостача" value={`${fq(short.quantity)} шт${money(short)}`} />
          <SumRow label="Брак (не принят в продажу)" value={`${fq(defect.quantity)} шт${money(defect)}`} />
          <SumRow label="Лишнее и не из накладной" value={`${fq(extra.quantity)} шт${money(extra)}`} />
          <SumRow label="По накладной" value={`${fq(invoice.quantity)} шт${money(invoice)}`} />
          <SumRow label="Принято в продажу" value={`${fq(accepted.quantity)} шт${money(accepted)}`} strong />
        </tbody>
      </table>

      <PrintSignatures left="Принял (ФИО, подпись)" right="Представитель поставщика (ФИО, подпись)" />
      {defect.quantity > 0 ? (
        <p className="mt-3.5 text-[11.5px] text-slate-600">Брак на склад не приходовался и возвращается поставщику.</p>
      ) : null}
    </PrintPage>
  );
}

function SumRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <tr>
      <td className={strong ? "font-bold" : undefined}>{label}</td>
      <td className="num font-bold">{value}</td>
    </tr>
  );
}
