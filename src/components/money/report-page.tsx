"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2 } from "lucide-react";

import { downloadBlob, writeWorkbook } from "@/components/import/import-files";
import { PLACE_DOT, money, monthGenitive, monthLabel } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { ProfitView } from "@/components/money/profit-view";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PLACE_LABELS, type MoneyPlace, type ReportLine, type ReportPageData } from "@/modules/money/types";

const PLACES: MoneyPlace[] = ["cash", "cashless", "bank"];

function Bars({ lines, tone, byMethod }: { lines: ReportLine[]; tone: string; byMethod: boolean }) {
  const max = Math.max(...lines.map((line) => Math.abs(line.amount)), 1);
  if (lines.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">За месяц ничего нет.</p>;
  return (
    <div className="space-y-2.5">
      {lines.map((line) => (
        // A phone: the name and the sum on one line, the bar under them at full width — beside them it was a stub.
        <div key={line.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[minmax(0,11rem)_1fr_auto]">
          <span className="flex min-w-0 items-center gap-1.5">
            {byMethod && line.place ? <span className={cn("size-2 shrink-0 rounded-full", PLACE_DOT[line.place])} /> : null}
            <span className="truncate">{line.name}</span>
          </span>
          <div className="order-last col-span-2 h-2.5 overflow-hidden rounded-full bg-slate-100 sm:order-none sm:col-span-1">
            <i
              className={cn("block h-full rounded-full", byMethod && line.place ? PLACE_DOT[line.place] : tone)}
              style={{
                width: `${Math.max(2, (Math.abs(line.amount) / max) * 100)}%`,
                opacity: byMethod ? 0.75 : 1,
              }}
            />
          </div>
          <span className="whitespace-nowrap text-right font-semibold tabular-nums sm:w-24">{money(line.amount)}</span>
        </div>
      ))}
    </div>
  );
}

function PlaceLine({ values }: { values: Record<MoneyPlace, number> }) {
  return (
    <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t pt-3 text-sm text-muted-foreground">
      {PLACES.filter((place) => values[place] !== 0).map((place) => (
        <span key={place} className="flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", PLACE_DOT[place])} />
          {PLACE_LABELS[place]} <b className="tabular-nums text-foreground">{money(values[place])}</b>
        </span>
      ))}
    </div>
  );
}

export type ReportTab = "profit" | "money";

function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="inline-flex rounded-lg border bg-slate-50 p-1" role="tablist" aria-label={label}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={cn(
            "rounded-md px-3 py-1 text-sm transition-colors",
            value === id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function ReportPage({ data, tab: initialTab }: { data: ReportPageData; tab: ReportTab }) {
  const router = useRouter();
  const unit = currencyLabel(data.currency);
  const [tab, setTab] = useState<ReportTab>(initialTab);
  const [view, setView] = useState<"categories" | "methods">("categories");
  const [exporting, startExport] = useTransition();
  const { report, profit } = data;
  const result = report.income - report.expense;
  const current = data.today.slice(0, 7);
  const recent = data.months.slice(0, 3).reverse();
  const older = data.months.slice(3);
  const period =
    report.month === current
      ? `за 1–${Number(data.today.slice(8, 10))} ${monthGenitive(report.month)}`
      : `за ${monthLabel(report.month, data.today).toLowerCase()}`;

  function open(month: string) {
    router.push(`/dashboard/money/report?month=${month}${tab === "money" ? "&tab=money" : ""}`);
  }

  function switchTab(next: ReportTab) {
    setTab(next);
    // Keeps the tab on reload and in the link without asking the server again.
    window.history.replaceState(null, "", `/dashboard/money/report?month=${report.month}${next === "money" ? "&tab=money" : ""}`);
  }

  function download() {
    startExport(async () => {
      const rows: Array<Array<string | number>> = [["Раздел", "Строка", "Где деньги", `Сумма, ${unit}`]];
      const add = (section: string, lines: ReportLine[]) =>
        lines.forEach((line) => rows.push([section, line.name, line.place ? PLACE_LABELS[line.place] : "", line.amount]));
      rows.push(
        ["Итого", "Пришло денег", "", report.income],
        ["Итого", "Ушло денег", "", report.expense],
        ["Итого", "Итог по деньгам", "", result],
      );
      add("Пришло — по статьям", report.incomeByCategory);
      add("Ушло — по статьям", report.expenseByCategory);
      add("Пришло — как платили", report.incomeByMethod);
      add("Ушло — чем платили", report.expenseByMethod);
      for (const place of PLACES) rows.push(["Пришло — куда", PLACE_LABELS[place], "", report.incomeByPlace[place]]);
      for (const place of PLACES) rows.push(["Ушло — откуда", PLACE_LABELS[place], "", report.expenseByPlace[place]]);
      const pl: Array<Array<string | number>> = [["Строка", "Пояснение", `Сумма, ${unit}`]];
      const sub = (lines: Array<{ name: string; amount: number }>, sign: number) =>
        lines.forEach((line) => pl.push([`   ${line.name}`, "", sign * line.amount]));
      pl.push(
        ["Продажи", `${profit.salesCount} чеков и заказов`, profit.sales],
        ...(profit.manualSales ? [["Выручка без чеков", "внесена в «Операциях», себестоимость неизвестна", profit.manualSales]] : []),
        ["Возвраты", `${profit.returnsCount} возвратов`, -profit.returns],
        ["Выручка", "", profit.revenue],
        ["Себестоимость проданного", "по закупочной цене", -profit.cost],
        ["Валовая прибыль", "", profit.gross],
        ["Расходы", "из «Операций»", -profit.expenses],
      );
      sub(profit.expenseLines, -1);
      pl.push(["Списания и недостачи товара", "по себестоимости", -profit.losses]);
      sub(profit.lossLines, -1);
      pl.push(["Прочие доходы", "", profit.otherIncome]);
      sub(profit.otherIncomeLines, 1);
      pl.push(["Прибыль", "", profit.profit]);
      if (profit.noCost.lines > 0) {
        pl.push([], ["Нет себестоимости", `${profit.noCost.lines} проданных строк, прибыль завышена на их выручку`, profit.noCost.revenue]);
      }
      pl.push([], ["По точкам и каналам", "Продаж", "Выручка", "Валовая прибыль"]);
      profit.byPlace.forEach((place) => pl.push([place.name, place.count, place.revenue, place.gross ?? ""]));
      pl.push([], ["Больше всего заработали на", "Продано, шт", "Выручка", "Валовая прибыль"]);
      profit.topGoods.forEach((item) => pl.push([item.name, item.quantity, item.revenue, item.gross]));
      downloadBlob(
        await writeWorkbook([
          { name: "Прибыль", rows: pl, widths: [34, 44, 16, 16] },
          { name: "Деньги", rows, widths: [24, 30, 18, 16] },
        ]),
        `itogi-${report.month}.xlsx`,
      );
    });
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Итоги месяца"
        description="Прибыль — сколько заработали на проданном за месяц. Деньги — сколько пришло и ушло, по статьям или по способам оплаты."
        hint={
          <>
            <p>
              Прибыль = выручка − себестоимость проданного − расходы − списания товара + прочие доходы. Продажа считается в месяце, когда
              товар отдали покупателю, возврат — в месяце возврата. Оплата поставщику и возврат денег покупателю — не расходы. Зарплата — по
              выплатам. «Выручка магазина», внесённая в «Операциях» без чека, входит в выручку без себестоимости.
            </p>
            <p>В деньгах переводы между своими (сдали выручку в банк) и начальные остатки не входят. Отменённые операции не считаются.</p>
          </>
        }
        badge={
          <Seg
            label="Что показать"
            value={tab}
            onChange={switchTab}
            options={[
              ["profit", "Прибыль"],
              ["money", "Деньги"],
            ]}
          />
        }
        action={
          // A phone: the months stretch beside Excel (and «Раньше…»), so no control is left alone on a row.
          // From 640 the wrapper dissolves into the header's own row.
          <div className="flex flex-wrap gap-2 sm:contents">
            <div className="flex min-w-0 flex-1 rounded-lg border bg-slate-50 p-1 sm:inline-flex sm:flex-none">
              {recent.map((month) => (
                <button
                  key={month}
                  type="button"
                  onClick={() => open(month)}
                  className={cn(
                    "flex-1 whitespace-nowrap rounded-md px-2 py-1 text-sm transition-colors sm:flex-none sm:px-3",
                    report.month === month
                      ? "bg-white font-semibold text-primary shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {monthLabel(month, data.today)}
                </button>
              ))}
            </div>
            {older.length > 0 ? (
              <select
                className={cn(selectClassName, "w-auto min-w-0 flex-1 sm:w-40 sm:flex-none")}
                value={older.includes(report.month) ? report.month : ""}
                onChange={(event) => event.target.value && open(event.target.value)}
                aria-label="Другой месяц"
              >
                <option value="">Раньше…</option>
                {older.map((month) => (
                  <option key={month} value={month}>
                    {monthLabel(month)}
                  </option>
                ))}
              </select>
            ) : null}
            <Button variant="outline" onClick={download} disabled={exporting}>
              {exporting ? <Loader2 className="animate-spin" /> : <Download />}
              Excel
            </Button>
          </div>
        }
      />

      {tab === "profit" ? <ProfitView profit={profit} period={period} unit={unit} /> : null}

      {tab === "money" ? (
        <>
          {/* Two cards per row on a phone; the figure is smaller in a narrow card, so that millions fit. */}
          <div className={cn("grid grid-cols-2 gap-3", data.debt !== null ? "md:grid-cols-4" : "md:grid-cols-3")}>
            <Card className="p-4">
              <small className="text-xs text-muted-foreground">Пришло денег</small>
              <b className="block whitespace-nowrap text-xl font-semibold tabular-nums text-emerald-700 lg:text-2xl">+{money(report.income)}</b>
              <span className="text-xs text-muted-foreground">{period}</span>
            </Card>
            <Card className="p-4">
              <small className="text-xs text-muted-foreground">Ушло денег</small>
              <b className="block whitespace-nowrap text-xl font-semibold tabular-nums text-red-600 lg:text-2xl">−{money(report.expense)}</b>
              <span className="text-xs text-muted-foreground">
                {report.supplierPayments ? `из них поставщикам ${money(report.supplierPayments)}` : "поставщикам не платили"}
              </span>
            </Card>
            {/* Without the debt card there are three: on a phone the result then takes the whole second row. */}
            <Card className={cn("border-primary/30 bg-primary/5 p-4", data.debt === null && "max-md:col-span-2")}>
              <small className="text-xs text-muted-foreground">Итог по деньгам</small>
              <b className="block whitespace-nowrap text-xl font-semibold tabular-nums lg:text-2xl">
                {result >= 0 ? "+" : "−"}
                {money(Math.abs(result))}
              </b>
              <span className="text-xs text-muted-foreground">пришло минус ушло, {unit}</span>
            </Card>
            {data.debt !== null ? (
              <Card className="border-red-100 p-4">
                <small className="text-xs text-muted-foreground">Должны поставщикам</small>
                <b className="block whitespace-nowrap text-xl font-semibold tabular-nums text-red-600 lg:text-2xl">{money(data.debt)}</b>
                <span className="text-xs text-muted-foreground">на сегодня</span>
              </Card>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg border bg-slate-50 p-1">
              {(
                [
                  ["categories", "По статьям"],
                  ["methods", "По способам оплаты"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm transition-colors",
                    view === id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-xs text-muted-foreground">
              {view === "categories" ? "за что пришли и ушли деньги" : "как платили нам и как платили мы"}
            </span>
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">{view === "categories" ? "Пришло — по статьям" : "Пришло — как платили"}</h3>
              <Bars
                lines={view === "categories" ? report.incomeByCategory : report.incomeByMethod}
                tone="bg-emerald-500"
                byMethod={view === "methods"}
              />
              {view === "methods" ? <PlaceLine values={report.incomeByPlace} /> : null}
            </Card>
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">{view === "categories" ? "Ушло — по статьям" : "Ушло — чем платили"}</h3>
              <Bars
                lines={view === "categories" ? report.expenseByCategory : report.expenseByMethod}
                tone="bg-red-500"
                byMethod={view === "methods"}
              />
              {view === "methods" ? <PlaceLine values={report.expenseByPlace} /> : null}
              {report.transfers ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  Переводы между своими ({money(report.transfers)}) не входят: например, сдали наличные в банк.
                </p>
              ) : null}
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
