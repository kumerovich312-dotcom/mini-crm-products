"use client";

import { useState } from "react";

import { PrintHead, PrintMeta, PrintOption, PrintPage, PrintSignatures, printDate, printDateTime } from "@/components/stock/print-parts";
import type { DocumentPrintData } from "@/modules/stock/documents.actions";
import { documentNumber, type StockDocumentLine } from "@/modules/stock/types";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

/** Rows left for goods found on the shelf that are not on the list. */
const SPARE_ROWS = 3;

type Group = { title: string | null; lines: StockDocumentLine[] };

function groupByCategory(lines: StockDocumentLine[], categories: DocumentPrintData["categories"]): Group[] {
  const groups = new Map<string, { order: number; lines: StockDocumentLine[] }>();
  for (const line of lines) {
    const category = categories[line.productId] ?? { path: "", order: Number.MAX_SAFE_INTEGER };
    const group = groups.get(category.path) ?? { order: category.order, lines: [] };
    group.lines.push(line);
    groups.set(category.path, group);
  }
  return [...groups.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([path, group]) => ({ title: path || "Без категории", lines: group.lines }));
}

/**
 * «Лист для подсчёта»: the count's lines on paper, by category. Blind by default — without the book
 * quantity, so people write what they see; the book column is one tick away.
 */
export function CountSheet({ data, printedAt }: { data: DocumentPrintData; printedAt: string }) {
  const doc = data.document;
  const number = documentNumber(doc.kind, doc.number);
  const [withBook, setWithBook] = useState(false);
  const [byCategory, setByCategory] = useState(true);
  const [onlyTodo, setOnlyTodo] = useState(false);

  const lines = onlyTodo ? doc.lines.filter((line) => line.quantity === null) : doc.lines;
  const groups: Group[] = byCategory ? groupByCategory(lines, data.categories) : [{ title: null, lines }];
  const columns = withBook ? 7 : 6;
  // Row numbers run through the groups and on into the spare rows.
  const starts: number[] = [];
  let index = 0;
  for (const group of groups) {
    starts.push(index);
    index += group.lines.length;
  }

  return (
    <PrintPage
      back={{ href: `/dashboard/stock/documents/${doc.id}`, label: `Инвентаризация ${number}` }}
      options={
        <>
          <PrintOption checked={withBook} onChange={setWithBook} label="Показывать «По учёту»" />
          <PrintOption checked={byCategory} onChange={setByCategory} label="По категориям" />
          <PrintOption checked={onlyTodo} onChange={setOnlyTodo} label="Только непосчитанные" />
        </>
      }
    >
      <PrintHead
        title="Лист для подсчёта"
        subtitle={`Инвентаризация ${number} от ${printDate(doc.docDate)} · ${data.companyName}`}
        right={<>Напечатан {printDateTime(printedAt)}</>}
      />
      <PrintMeta
        items={[
          ["Точка", data.warehouseName],
          ["Учёт зафиксирован", doc.countStartedAt ? printDateTime(doc.countStartedAt) : "—"],
          ["Что считаем", `${lines.length} ${positions(lines.length)}${onlyTodo ? " (непосчитанные)" : ""}`],
          ["Считает", "______________________"],
        ]}
      />
      <table>
        <thead>
          <tr>
            <th style={{ width: 30 }}>№</th>
            <th>Товар и вариант</th>
            <th style={{ width: 100 }}>Артикул</th>
            <th style={{ width: 112 }}>Штрих-код</th>
            {withBook ? (
              <th className="num" style={{ width: 62 }}>
                По учёту
              </th>
            ) : null}
            <th style={{ width: 72, textAlign: "center" }}>Факт</th>
            <th style={{ width: 110 }}>Заметка</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group, groupIndex) => (
            <GroupRows key={group.title ?? "all"} group={group} columns={columns} withBook={withBook} start={starts[groupIndex]} />
          ))}
          {Array.from({ length: SPARE_ROWS }, (_, spare) => (
            <tr key={`spare-${spare}`}>
              <td className="text-slate-500">{index + spare + 1}</td>
              <td className="text-slate-400">{spare === 0 ? "Нашли товар не из списка:" : ""}</td>
              <td />
              <td />
              {withBook ? <td /> : null}
              <td />
              <td />
            </tr>
          ))}
        </tbody>
      </table>
      <PrintSignatures left="Считал (ФИО, подпись)" right="Проверил (ФИО, подпись)" />
      <p className="mt-3.5 text-[11.5px] text-slate-600">
        Пишите в «Факт», сколько лежит на самом деле. Пустую клетку не оставляйте: нет товара — пишите 0. Потом впишите числа в
        документ {number} или досканируйте товар.
      </p>
    </PrintPage>
  );
}

function GroupRows({ group, columns, withBook, start }: { group: Group; columns: number; withBook: boolean; start: number }) {
  return (
    <>
      {group.title ? (
        <tr className="group">
          <td colSpan={columns}>{group.title}</td>
        </tr>
      ) : null}
      {group.lines.map((line, lineIndex) => (
        <tr key={line.variantId}>
          <td className="text-slate-500">{start + lineIndex + 1}</td>
          <td>
            {line.productName}
            {line.variantTitle ? ` · ${line.variantTitle}` : ""}
          </td>
          <td className="mono">{line.sku}</td>
          <td className="mono">{line.barcode ?? ""}</td>
          {withBook ? <td className="num">{line.expected === null ? "" : quantityFormat.format(line.expected)}</td> : null}
          <td style={{ height: 26 }} />
          <td />
        </tr>
      ))}
    </>
  );
}

function positions(count: number) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "позиция";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "позиции";
  return "позиций";
}
