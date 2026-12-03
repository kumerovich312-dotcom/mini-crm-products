"use client";

import Link from "next/link";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Lock, Undo2 } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PLACE_LABELS, operationNumber, type MoneyPlace, type OperationRow } from "@/modules/money/types";

export const TIME_ZONE = "Asia/Bishkek";

/** 24150 → "24 150". */
export const money = (value: number) => formatAmount(Math.round(value * 100) / 100);

/** "+12 600", "−3 500", "0". */
export function signed(value: number) {
  if (value > 0) return `+${money(value)}`;
  if (value < 0) return `−${money(-value)}`;
  return "0";
}

/** "2026-12-03" → "03.12" (with the year when it is not this year's). */
export function dayMonth(date: string, today?: string) {
  const [year, month, day] = date.split("-");
  return `${day}.${month}${today && !today.startsWith(year) ? `.${year}` : ""}`;
}

export function timeOf(iso: string) {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });
}

const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const MONTHS_OF = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

/** "2026-12" → "Декабрь 2026" (or "Декабрь" for this year). */
export function monthLabel(value: string, today?: string) {
  const [year, month] = value.split("-");
  const name = MONTHS[Number(month) - 1] ?? value;
  return today && today.startsWith(year) ? name : `${name} ${year}`;
}

/** "2026-12-03" → "3 декабря". */
export function dayLong(date: string) {
  const [, month, day] = date.split("-");
  return `${Number(day)} ${MONTHS_OF[Number(month) - 1] ?? ""}`;
}

export const PLACE_DOT: Record<MoneyPlace, string> = {
  cash: "bg-emerald-500",
  cashless: "bg-violet-500",
  bank: "bg-blue-500",
};

export function PlaceDot({ place, className }: { place: MoneyPlace; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", PLACE_DOT[place], className)} />;
}

export function KindBadge({ kind, reversal }: { kind: OperationRow["kind"]; reversal?: boolean }) {
  const style = reversal
    ? { icon: Undo2, label: "Отмена", tone: "bg-slate-100 text-slate-600" }
    : kind === "in"
      ? { icon: ArrowDownLeft, label: "Приход", tone: "bg-emerald-50 text-emerald-700" }
      : kind === "out"
        ? { icon: ArrowUpRight, label: "Расход", tone: "bg-red-50 text-red-700" }
        : { icon: ArrowLeftRight, label: "Перевод", tone: "bg-blue-50 text-blue-700" };
  const Icon = style.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold", style.tone)}>
      <Icon className="size-3.5" />
      {style.label}
    </span>
  );
}

/** The change an operation made: приход «+», расход «−», a reverse row the other way round, a transfer as is. */
export function operationChange(row: OperationRow): { text: string; tone: string } {
  if (row.kind === "transfer") return { text: money(row.amount), tone: "text-blue-700" };
  const plus = (row.kind === "in") !== (row.reversesNumber !== null);
  return plus ? { text: `+${money(row.amount)}`, tone: "text-emerald-700" } : { text: `−${money(row.amount)}`, tone: "text-red-600" };
}

/** «Наличные» with «касса · Токтогула» under it; a transfer — from and to. */
export function PayCell({ row }: { row: OperationRow }) {
  if (row.kind === "transfer" && row.toPlace) {
    const from = row.place === "cash" && row.pointName ? `кассы «${row.pointName}»` : PLACE_LABELS[row.place].toLowerCase();
    const to = row.toPlace === "cash" && row.toPointName ? `кассу «${row.toPointName}»` : PLACE_LABELS[row.toPlace].toLowerCase();
    return (
      <div className="min-w-0 max-w-64">
        <span className="flex items-center gap-1.5 whitespace-nowrap font-medium">
          <PlaceDot place={row.place} />
          {PLACE_LABELS[row.place]}
          <span className="text-muted-foreground">→</span>
          <PlaceDot place={row.toPlace} />
          {PLACE_LABELS[row.toPlace]}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          из {from} в {to}
        </span>
      </div>
    );
  }
  const sub = row.place === "cash" ? `касса · ${row.pointName ?? ""}` : PLACE_LABELS[row.place].toLowerCase();
  return (
    <div className="min-w-0 max-w-56">
      <span className="flex items-center gap-1.5 whitespace-nowrap font-medium">
        <PlaceDot place={row.place} />
        {row.methodName ?? PLACE_LABELS[row.place]}
      </span>
      <span className="block truncate text-xs text-muted-foreground">{sub}</span>
    </div>
  );
}

export function CategoryChip({ name, system }: { name: string | null; system?: boolean }) {
  if (!name) return <span className="text-muted-foreground">—</span>;
  return (
    <span
      className={cn(
        "inline-flex max-w-44 items-center gap-1 truncate rounded-md px-2 py-0.5 text-xs font-medium",
        system ? "bg-slate-100 text-slate-600" : "bg-blue-50 text-blue-700",
      )}
    >
      {system ? <Lock className="size-3 shrink-0" /> : null}
      <span className="truncate">{name}</span>
    </span>
  );
}

function WhatCell({ row }: { row: OperationRow }) {
  const parts: React.ReactNode[] = [];
  if (row.supplierName && row.supplierId) {
    parts.push(
      <Link key="s" href={`/dashboard/suppliers/${row.supplierId}`} className="font-medium text-primary hover:underline">
        {row.supplierName}
      </Link>,
    );
  }
  if (row.documentLabel && row.documentId) {
    parts.push(
      <Link key="d" href={`/dashboard/stock/documents/${row.documentId}`} className="text-primary hover:underline">
        по {row.documentLabel}
      </Link>,
    );
  }
  if (row.counterparty) parts.push(<span key="c">{row.counterparty}</span>);
  if (row.comment) parts.push(<span key="m">{row.comment}</span>);
  return (
    <div className="min-w-48 max-w-80">
      <span className="line-clamp-2">
        {parts.length === 0 ? <span className="text-muted-foreground">—</span> : null}
        {parts.map((part, index) => (
          <span key={index}>
            {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
            {part}
          </span>
        ))}
      </span>
      {row.cancelledByNumber !== null ? (
        <span className="mt-0.5 inline-block rounded bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-500">
          отменена строкой № {operationNumber(row.cancelledByNumber)}
        </span>
      ) : null}
      {row.reversesNumber !== null ? (
        <span className="block text-xs text-muted-foreground">отмена № {operationNumber(row.reversesNumber)}</span>
      ) : null}
    </div>
  );
}

/** The journal of operations: «Касса» shows the latest, «Операции» — all of them. */
export function OperationsTable({
  rows,
  today,
  withNumber = true,
  canCancel = false,
  onCancel,
  empty,
}: {
  rows: OperationRow[];
  today: string;
  withNumber?: boolean;
  canCancel?: boolean;
  onCancel?: (row: OperationRow) => void;
  empty?: React.ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-sm">
        <thead>
          <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {withNumber ? <th className="w-16 px-3 py-2.5">№</th> : null}
            <th className="w-32 px-3 py-2.5">Когда, кто</th>
            <th className="w-28 px-3 py-2.5">Вид</th>
            <th className="px-3 py-2.5">Способ оплаты</th>
            <th className="px-3 py-2.5">Статья</th>
            <th className="px-3 py-2.5">Кому, за что</th>
            <th className="px-3 py-2.5 text-right">Сумма</th>
            {canCancel ? <th className="w-10 px-2 py-2.5" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                {empty ?? "Операций пока нет."}
              </td>
            </tr>
          ) : null}
          {rows.map((row) => {
            const change = operationChange(row);
            const cancelled = row.cancelledByNumber !== null;
            const reversal = row.reversesNumber !== null;
            return (
              <tr key={row.id} className={cn("border-b align-top last:border-b-0", cancelled && "bg-slate-50/60 text-muted-foreground")}>
                {withNumber ? <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{operationNumber(row.number)}</td> : null}
                <td className="max-w-36 px-3 py-2.5">
                  <span className="block whitespace-nowrap tabular-nums">
                    {dayMonth(row.opDate, today)} <span className="text-muted-foreground">{timeOf(row.createdAt)}</span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{row.createdByName}</span>
                </td>
                <td className="px-3 py-2.5">
                  <KindBadge kind={row.kind} reversal={reversal} />
                </td>
                <td className="px-3 py-2.5">
                  <PayCell row={row} />
                </td>
                <td className="px-3 py-2.5">
                  <CategoryChip name={row.categoryName} system={Boolean(row.systemKey)} />
                </td>
                <td className="px-3 py-2.5">
                  <WhatCell row={row} />
                </td>
                <td className={cn("whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums", change.tone, cancelled && "line-through opacity-60")}>
                  {change.text}
                </td>
                {canCancel ? (
                  <td className="px-2 py-2">
                    {!cancelled && !reversal && onCancel ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={() => onCancel(row)}
                            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600"
                            aria-label={`Отменить операцию № ${operationNumber(row.number)}`}
                          >
                            <Undo2 className="size-4" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>Отменить обратной строкой</TooltipContent>
                      </Tooltip>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** A notice over the page: what happened after a dialog closed. */
export function Notice({ notice, onClose }: { notice: { tone: "ok" | "error"; text: string } | null; onClose: () => void }) {
  if (!notice) return null;
  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm",
        notice.tone === "error" ? "border-red-100 bg-red-50 text-red-700" : "border-emerald-100 bg-emerald-50 text-emerald-800",
      )}
    >
      <span>{notice.text}</span>
      <button type="button" onClick={onClose} aria-label="Закрыть" className="opacity-60 hover:opacity-100">
        ×
      </button>
    </div>
  );
}

/** A big sum field: "3 500 сом". */
export function SumInput({
  value,
  onChange,
  unit,
  autoFocus,
  label,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  unit: string;
  autoFocus?: boolean;
  label: string;
  invalid?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex h-12 items-center rounded-md border bg-white px-3 shadow-sm focus-within:ring-2 focus-within:ring-ring",
        invalid ? "border-red-300" : "border-input",
      )}
    >
      <input
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/[^\d\s.,]/g, ""))}
        inputMode="decimal"
        autoFocus={autoFocus}
        aria-label={label}
        placeholder="0"
        className="min-w-0 flex-1 bg-transparent text-xl font-semibold tabular-nums outline-none placeholder:text-slate-300"
      />
      <span className="pl-2 text-sm text-muted-foreground">{unit}</span>
    </div>
  );
}

/** "3 500" or "1250,5" as typed → 3500, 1250.5; NaN when it is not a sum. */
export function typedSum(value: string): number {
  const text = value.replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return Number.NaN;
  return Number(text);
}

export function Field({ label, children, hint, className }: { label: string; children: React.ReactNode; hint?: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block min-w-0 space-y-1.5", className)}>
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

/** "2026-12" → "декабря". */
export function monthGenitive(value: string) {
  return MONTHS_OF[Number(value.split("-")[1]) - 1] ?? "";
}
