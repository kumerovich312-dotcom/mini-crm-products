"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Info, Loader2 } from "lucide-react";

import { downloadBlob, writeWorkbook } from "@/components/import/import-files";
import { PLACE_DOT, money, monthGenitive, monthLabel } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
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
        <div key={line.key} className="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="flex min-w-0 items-center gap-1.5">
            {byMethod && line.place ? <span className={cn("size-2 shrink-0 rounded-full", PLACE_DOT[line.place])} /> : null}
            <span className="truncate">{line.name}</span>
          </span>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
            <i
              className={cn("block h-full rounded-full", byMethod && line.place ? PLACE_DOT[line.place] : tone)}
              style={{ width: `${Math.max(2, (Math.abs(line.amount) / max) * 100)}%`, opacity: byMethod ? 0.75 : 1 }}
            />
          </div>
          <span className="w-24 text-right font-semibold tabular-nums">{money(line.amount)}</span>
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

export function ReportPage({ data }: { data: ReportPageData }) {
  const router = useRouter();
  const unit = currencyLabel(data.currency);
  const [view, setView] = useState<"categories" | "methods">("categories");
  const [exporting, startExport] = useTransition();
  const { report } = data;
  const result = report.income - report.expense;
  const current = data.today.slice(0, 7);
  const recent = data.months.slice(0, 3).reverse();
  const older = data.months.slice(3);
  const period =
    report.month === current
      ? `за 1–${Number(data.today.slice(8, 10))} ${monthGenitive(report.month)}`
      : `за ${monthLabel(report.month, data.today).toLowerCase()}`;

  function open(month: string) {
    router.push(`/dashboard/money/report?month=${month}`);
  }

  function download() {
    startExport(async () => {
      const rows: Array<Array<string | number>> = [["Раздел", "Строка", "Где деньги", `Сумма, ${unit}`]];
      const add = (section: string, lines: ReportLine[]) =>
        lines.forEach((line) => rows.push([section, line.name, line.place ? PLACE_LABELS[line.place] : "", line.amount]));
      rows.push(["Итого", "Пришло денег", "", report.income], ["Итого", "Ушло денег", "", report.expense], ["Итого", "Итог по деньгам", "", result]);
      add("Пришло — по статьям", report.incomeByCategory);
      add("Ушло — по статьям", report.expenseByCategory);
      add("Пришло — как платили", report.incomeByMethod);
      add("Ушло — чем платили", report.expenseByMethod);
      for (const place of PLACES) rows.push(["Пришло — куда", PLACE_LABELS[place], "", report.incomeByPlace[place]]);
      for (const place of PLACES) rows.push(["Ушло — откуда", PLACE_LABELS[place], "", report.expenseByPlace[place]]);
      downloadBlob(await writeWorkbook([{ name: "Итоги месяца", rows, widths: [24, 30, 18, 16] }]), `itogi-${report.month}.xlsx`);
    });
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Итоги месяца"
        description="Сколько денег пришло и ушло за месяц — по статьям или по способам оплаты."
        hint={<p>Переводы между своими (сдали выручку в банк) и начальные остатки не входят. Отменённые операции не считаются.</p>}
        action={
          <>
            <div className="inline-flex rounded-lg border bg-slate-50 p-1">
              {recent.map((month) => (
                <button
                  key={month}
                  type="button"
                  onClick={() => open(month)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm transition-colors",
                    report.month === month ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {monthLabel(month, data.today)}
                </button>
              ))}
            </div>
            {older.length > 0 ? (
              <select
                className={cn(selectClassName, "w-40")}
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
          </>
        }
      />

      <div className={cn("grid gap-3", data.debt !== null ? "md:grid-cols-4" : "md:grid-cols-3")}>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Пришло денег</small>
          <b className="block text-2xl font-semibold tabular-nums text-emerald-700">+{money(report.income)}</b>
          <span className="text-xs text-muted-foreground">{period}</span>
        </Card>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Ушло денег</small>
          <b className="block text-2xl font-semibold tabular-nums text-red-600">−{money(report.expense)}</b>
          <span className="text-xs text-muted-foreground">
            {report.supplierPayments ? `из них поставщикам ${money(report.supplierPayments)}` : "поставщикам не платили"}
          </span>
        </Card>
        <Card className="border-primary/30 bg-primary/5 p-4">
          <small className="text-xs text-muted-foreground">Итог по деньгам</small>
          <b className="block text-2xl font-semibold tabular-nums">
            {result >= 0 ? "+" : "−"}
            {money(Math.abs(result))}
          </b>
          <span className="text-xs text-muted-foreground">пришло минус ушло, {unit}</span>
        </Card>
        {data.debt !== null ? (
          <Card className="border-red-100 p-4">
            <small className="text-xs text-muted-foreground">Должны поставщикам</small>
            <b className="block text-2xl font-semibold tabular-nums text-red-600">{money(data.debt)}</b>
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
        <span className="text-xs text-muted-foreground">{view === "categories" ? "за что пришли и ушли деньги" : "как платили нам и как платили мы"}</span>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">{view === "categories" ? "Пришло — по статьям" : "Пришло — как платили"}</h3>
          <Bars lines={view === "categories" ? report.incomeByCategory : report.incomeByMethod} tone="bg-emerald-500" byMethod={view === "methods"} />
          {view === "methods" ? <PlaceLine values={report.incomeByPlace} /> : null}
        </Card>
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">{view === "categories" ? "Ушло — по статьям" : "Ушло — чем платили"}</h3>
          <Bars lines={view === "categories" ? report.expenseByCategory : report.expenseByMethod} tone="bg-red-500" byMethod={view === "methods"} />
          {view === "methods" ? <PlaceLine values={report.expenseByPlace} /> : null}
          {report.transfers ? (
            <p className="mt-3 text-xs text-muted-foreground">
              Переводы между своими ({money(report.transfers)}) не входят: например, сдали наличные в банк.
            </p>
          ) : null}
        </Card>
      </div>

      <Card className="flex gap-3 border-dashed bg-slate-50/60 p-4 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" />
        <div>
          <b className="text-slate-700">Прибыль появится вместе с заказами.</b> Тогда у каждой продажи будет себестоимость, и здесь будет:
          выручка − себестоимость проданного − расходы = прибыль.
        </div>
      </Card>
    </div>
  );
}
