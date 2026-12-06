"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Download, Loader2, Search, Tags } from "lucide-react";

import { downloadBlob, fileDate, writeWorkbook } from "@/components/import/import-files";
import { CancelOperationDialog } from "@/components/money/money-dialogs";
import { Notice, OperationsTable, money, monthLabel, timeOf } from "@/components/money/money-parts";
import { MoneySettingsDialog } from "@/components/money/money-settings-dialog";
import { OperationDialog } from "@/components/money/operation-dialog";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { exportOperationRows } from "@/modules/money/money.actions";
import { OPERATION_KIND_LABELS, PLACE_LABELS, operationNumber, type OperationKind, type OperationRow, type OperationsPageData } from "@/modules/money/types";

type Dialog = { type: "operation"; kind: OperationKind } | { type: "cancel"; row: OperationRow } | { type: "settings" } | null;

const KIND_TABS: Array<{ id: string; label: string }> = [
  { id: "", label: "Все" },
  { id: "in", label: "Приход" },
  { id: "out", label: "Расход" },
  { id: "transfer", label: "Переводы" },
];

function exportRows(rows: OperationRow[], unit: string) {
  const header = ["№", "Дата", "Время", "Вид", "Способ оплаты", "Где деньги", "Куда (перевод)", "Статья", "Поставщик", "Кому", "Комментарий", "Документ", `Сумма, ${unit}`, "Кто", "Отмена"];
  const body = rows.map((row) => {
    const where = row.place === "cash" ? `Наличные · ${row.pointName ?? ""}` : PLACE_LABELS[row.place];
    const to = row.toPlace ? (row.toPlace === "cash" ? `Наличные · ${row.toPointName ?? ""}` : PLACE_LABELS[row.toPlace]) : "";
    return [
      operationNumber(row.number),
      row.opDate.split("-").reverse().join("."),
      timeOf(row.createdAt),
      row.reversesNumber !== null ? "Отмена" : OPERATION_KIND_LABELS[row.kind],
      row.kind === "transfer" ? "" : (row.methodName ?? ""),
      where,
      to,
      row.categoryName ?? "",
      row.supplierName ?? "",
      row.counterparty ?? "",
      row.comment ?? "",
      row.documentLabel ?? "",
      row.kind === "transfer" || (row.kind === "in") !== (row.reversesNumber !== null) ? row.amount : -row.amount,
      row.createdByName,
      row.reversesNumber !== null
        ? `отменяет № ${operationNumber(row.reversesNumber)}`
        : row.cancelledByNumber !== null
          ? `отменена № ${operationNumber(row.cancelledByNumber)}`
          : "",
    ];
  });
  return [header, ...body];
}

export function OperationsPage({ data, openSettings = false }: { data: OperationsPageData; openSettings?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const unit = currencyLabel(data.currency);
  const [search, setSearch] = useState(data.filters.query);
  const [dialog, setDialog] = useState<Dialog>(openSettings && data.rights.settings ? { type: "settings" } : null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [exporting, startExport] = useTransition();

  function setParam(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    router.push(`${pathname}${next.size ? `?${next}` : ""}`);
  }

  function done(text: string) {
    setDialog(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  }

  function download() {
    startExport(async () => {
      const result = await exportOperationRows({ ...data.filters, kind: data.filters.kind ?? null });
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      const blob = await writeWorkbook([
        { name: "Операции", rows: exportRows(result.data, unit), widths: [8, 11, 7, 10, 20, 26, 26, 22, 26, 20, 34, 10, 14, 20, 16] },
      ]);
      const period = data.filters.month === "all" ? "vse" : data.filters.month;
      downloadBlob(blob, `operacii-${period}-${fileDate()}.xlsx`);
    });
  }

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const monthText = data.filters.month === "all" ? "За всё время" : `За ${monthLabel(data.filters.month, data.today).toLowerCase()}`;
  const result = data.totals.income - data.totals.expense;
  const months = data.months.includes(data.filters.month) || data.filters.month === "all" ? data.months : [data.filters.month, ...data.months];
  // The header buttons on a phone. Under 380 px the icons go, so the words still fit their columns.
  const phoneButton = "gap-1.5 max-[379px]:[&>svg]:hidden sm:gap-2";
  // Three in a row; four (Excel and the three operations, without the settings) — two rows of two.
  const moneySpan = data.rights.settings === data.form.canTransfer ? "col-span-2" : "col-span-3";

  return (
    <div className="space-y-4">
      <PageHeader
        title="Операции"
        description="Все приходы, расходы и переводы. У каждой — способ оплаты: наличные, карта, MKassa, перевод."
        hint={<p>Изменить или удалить операцию нельзя — только отменить обратной строкой. Так видно, что было на самом деле.</p>}
        action={
          // A phone: the buttons stand in even rows of a six-column grid — the settings and Excel, then the
          // operations — and a narrow column takes from a button's padding. From 640 the grid dissolves into
          // the header's own row, as before.
          <div className="grid grid-cols-6 gap-2 sm:contents">
            {data.rights.settings ? (
              <Button variant="ghost" className={cn(phoneButton, "col-span-4")} onClick={() => setDialog({ type: "settings" })}>
                <Tags />
                Статьи и способы оплаты
              </Button>
            ) : null}
            <Button
              variant="outline"
              className={cn(phoneButton, data.rights.settings ? "col-span-2" : moneySpan)}
              onClick={download}
              disabled={exporting || data.total === 0}
            >
              {exporting ? <Loader2 className="animate-spin" /> : <Download />}
              Excel
            </Button>
            <Button variant="outline" className={cn(phoneButton, moneySpan, "text-emerald-700")} onClick={() => setDialog({ type: "operation", kind: "in" })}>
              <ArrowDownLeft />
              Приход
            </Button>
            <Button variant="outline" className={cn(phoneButton, moneySpan, "text-red-600")} onClick={() => setDialog({ type: "operation", kind: "out" })}>
              <ArrowUpRight />
              Расход
            </Button>
            {data.form.canTransfer ? (
              <Button className={cn(phoneButton, moneySpan)} onClick={() => setDialog({ type: "operation", kind: "transfer" })}>
                <ArrowLeftRight />
                Перевод
              </Button>
            ) : null}
          </div>
        }
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <Card className="overflow-hidden">
        {/* A phone: the tabs and the search take the whole width, the month and the way to pay share a row. */}
        <div className="grid grid-cols-2 gap-2 border-b p-3 sm:flex sm:flex-wrap sm:items-center">
          <div className="col-span-2 flex rounded-lg border bg-slate-50 p-1 sm:inline-flex">
            {KIND_TABS.map((tab) => (
              <button
                key={tab.id || "all"}
                type="button"
                onClick={() => setParam({ kind: tab.id || null })}
                className={cn(
                  "flex-1 whitespace-nowrap rounded-md px-2 py-1.5 text-sm transition-colors sm:flex-none sm:px-3 sm:py-1",
                  (data.filters.kind ?? "") === tab.id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {/* On a phone the two selects get less right padding: with the usual one «Декабрь 2026» was cut. */}
          <select
            className={cn(selectClassName, "pr-3 sm:w-40 sm:pr-8 lg:w-44")}
            value={data.filters.month}
            onChange={(event) => setParam({ month: event.target.value })}
            aria-label="Месяц"
          >
            {months.map((month) => (
              <option key={month} value={month}>
                {monthLabel(month)}
              </option>
            ))}
            <option value="all">За всё время</option>
          </select>
          <select
            className={cn(selectClassName, "pr-3 sm:w-48 sm:pr-8 lg:w-56")}
            value={data.filters.pay ?? ""}
            onChange={(event) => setParam({ pay: event.target.value || null })}
            aria-label="Способ оплаты"
          >
            {/* Short: in half a phone's width «Любой способ оплаты» was cut mid-word. */}
            <option value="">Любой способ</option>
            {(["cash", "cashless", "bank"] as const).map((place) => {
              const items = data.payFilterOptions.filter((option) => option.place === place);
              if (items.length === 0) return null;
              return (
                <optgroup key={place} label={PLACE_LABELS[place]}>
                  {items.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <select
            className={cn(selectClassName, "col-span-2 sm:w-48")}
            value={data.filters.categoryId ?? ""}
            onChange={(event) => setParam({ category: event.target.value || null })}
            aria-label="Статья"
          >
            <option value="">Любая статья</option>
            {(["in", "out"] as const).map((direction) => (
              <optgroup key={direction} label={direction === "in" ? "Приход" : "Расход"}>
                {data.categoryOptions
                  .filter((option) => option.direction === direction)
                  .map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <form
            className="relative col-span-2 sm:min-w-56 sm:flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              setParam({ q: search.trim() || null });
            }}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Комментарий, поставщик, сумма, №" className="pl-9" />
          </form>
        </div>

        <OperationsTable
          rows={data.items}
          today={data.today}
          canCancel={data.rights.cancel}
          onCancel={(row) => setDialog({ type: "cancel", row })}
          empty="Операций не найдено. Поменяйте фильтры или проведите первую операцию."
        />

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t bg-slate-50/60 px-4 py-3 text-sm">
          <span>
            {monthText}: приход <b className="tabular-nums text-emerald-700">+{money(data.totals.income)}</b>
          </span>
          <span>
            расход <b className="tabular-nums text-red-600">−{money(data.totals.expense)}</b>
          </span>
          <span>
            итог <b className="tabular-nums">{result >= 0 ? "+" : "−"}{money(Math.abs(result))}</b>
          </span>
          {data.totals.transfers ? (
            <span className="text-muted-foreground">
              переводы между своими — {money(data.totals.transfers)}, в итог не входят
            </span>
          ) : null}
          {pages > 1 ? (
            <span className="ml-auto flex items-center gap-2 text-muted-foreground">
              <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setParam({ page: String(data.page - 1) })}>
                Назад
              </Button>
              {data.page} из {pages}
              <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setParam({ page: String(data.page + 1) })}>
                Дальше
              </Button>
            </span>
          ) : null}
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">Период — по дате операции. Начальные остатки в приход не входят.</p>

      {dialog?.type === "operation" ? (
        <OperationDialog form={data.form} currency={data.currency} initialKind={dialog.kind} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.type === "cancel" ? <CancelOperationDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.type === "settings" ? (
        <MoneySettingsDialog
          onClose={(changed) => {
            setDialog(null);
            // Came from «Настройки»: the mark leaves the address, so a reload does not open the window again.
            if (openSettings) router.replace(pathname);
            if (changed) router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
