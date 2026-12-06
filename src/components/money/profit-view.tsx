"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, TrendingUp } from "lucide-react";

import { plural } from "@/components/customers/customer-parts";
import { money } from "@/components/money/money-parts";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ProfitLine, ProfitReport } from "@/modules/money/types";

/** "+56 400" / "−3 100" with a real minus. */
function sign(value: number) {
  if (value > 0) return `+${money(value)}`;
  if (value < 0) return `−${money(-value)}`;
  return "0";
}

/** "1 500" / "−500": a plain amount with a real minus. */
function plain(value: number) {
  return value < 0 ? `−${money(-value)}` : money(value);
}

const percent = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null);
const percentText = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%`);

function Row({
  label,
  note,
  value,
  tone,
  strong,
  sub,
}: {
  label: string;
  note?: string;
  value: number;
  tone?: "plus" | "minus";
  strong?: boolean;
  sub?: ProfitLine[];
}) {
  // What the line does to the profit: a minus line shows its amount taken away (a count surplus comes out as a plus).
  const shown = tone === "minus" ? -value : value;
  return (
    <>
      <div
        className={cn(
          "flex items-baseline justify-between gap-3 border-b border-dashed px-4 py-2.5 text-sm last:border-b-0",
          strong && "border-solid bg-slate-50 font-semibold",
        )}
      >
        <span>
          {label}
          {note ? <span className="ml-1 text-xs font-normal text-muted-foreground">{note}</span> : null}
        </span>
        <span className={cn("whitespace-nowrap tabular-nums", tone && shown < 0 && "text-red-600", tone && shown > 0 && "text-emerald-700")}>
          {tone ? sign(shown) : plain(value)}
        </span>
      </div>
      {sub && sub.length > 1
        ? sub.map((line) => (
            <div key={line.key} className="flex justify-between gap-3 px-4 py-1 pl-8 text-[13px] text-muted-foreground">
              <span>{line.name}</span>
              <span className="whitespace-nowrap tabular-nums">{plain(line.amount)}</span>
            </div>
          ))
        : null}
    </>
  );
}

export function ProfitView({ profit, period, unit }: { profit: ProfitReport; period: string; unit: string }) {
  const [showNoCost, setShowNoCost] = useState(false);
  // Shares only over receipts and orders: revenue entered by hand has no cost and would inflate them.
  const knownGross = profit.gross - profit.manualSales;
  const grossShare = percent(knownGross, profit.revenue - profit.manualSales);
  const markup = percent(knownGross, profit.cost);
  const shareNote = profit.manualSales ? " по чекам и заказам" : "";
  const spent = profit.expenses + profit.losses;
  const spentNote = [...profit.expenseLines.map((line) => line.name.toLowerCase()), ...(profit.losses ? ["списания"] : [])]
    .slice(0, 4)
    .join(", ");
  const empty = profit.salesCount === 0 && profit.returnsCount === 0 && profit.manualSales === 0;

  return (
    <>
      {/* Two cards per row on a phone; the figure is smaller in a narrow card, so that millions fit. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Выручка</small>
          <b className="block whitespace-nowrap text-xl font-semibold tabular-nums lg:text-2xl">{plain(profit.revenue)}</b>
          <span className="text-xs text-muted-foreground">
            продажи {money(profit.sales)}
            {profit.manualSales ? ` + без чеков ${money(profit.manualSales)}` : ""}
            {profit.returns ? ` − возвраты ${money(profit.returns)}` : ""}
          </span>
        </Card>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Валовая прибыль</small>
          <b className="block whitespace-nowrap text-xl font-semibold tabular-nums lg:text-2xl">{sign(profit.gross)}</b>
          <span className="text-xs text-muted-foreground">
            {percentText(grossShare)} выручки · наценка {percentText(markup)}
            {shareNote}
          </span>
        </Card>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Расходы и списания</small>
          <b className={cn("block whitespace-nowrap text-xl font-semibold tabular-nums lg:text-2xl", spent > 0 && "text-red-600")}>{sign(-spent)}</b>
          <span className="block truncate text-xs text-muted-foreground" title={spentNote}>
            {spentNote || "за месяц не было"}
          </span>
        </Card>
        <Card className={cn("p-4", profit.profit >= 0 ? "border-emerald-200 bg-emerald-50/60" : "border-red-200 bg-red-50/60")}>
          <small className="text-xs text-muted-foreground">Прибыль</small>
          <b
            className={cn(
              "block whitespace-nowrap text-xl font-semibold tabular-nums lg:text-2xl",
              profit.profit >= 0 ? "text-emerald-700" : "text-red-600",
            )}
          >
            {sign(profit.profit)}
          </b>
          <span className="text-xs text-muted-foreground">
            {period}, {unit}
          </span>
        </Card>
      </div>

      {profit.noCost.lines > 0 || profit.manualSales > 0 ? (
        <Card className="border-amber-200 bg-amber-50 p-0 text-sm text-amber-900">
          {profit.manualSales > 0 ? (
            <div className="flex items-center gap-3 px-4 py-2.5">
              <AlertTriangle className="size-4 shrink-0 text-amber-600" />
              <span className="min-w-0 flex-1">
                <b>Выручка без чеков {money(profit.manualSales)}</b> внесена вручную в «Операциях» — что за товар продали, система не знает.
                Его себестоимость не вычтена, и прибыль завышена. Продавайте через кассу или заказы — тогда прибыль будет точной.
              </span>
            </div>
          ) : null}
          {profit.noCost.lines > 0 ? (
            <div
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5",
                profit.manualSales > 0 && "border-t border-amber-200",
              )}
            >
              <AlertTriangle className="size-4 shrink-0 text-amber-600" />
              {/* The text keeps at least 12rem: on a phone the link then drops under it instead of squeezing it. */}
              <span className="min-w-0 flex-1 basis-48">
                <b>
                  У {profit.noCost.lines} {plural(profit.noCost.lines, "проданной строки", "проданных строк", "проданных строк")} нет
                  себестоимости
                </b>{" "}
                — товар заведён без закупочной цены. Прибыль по ним завышена на их выручку ({money(profit.noCost.revenue)}).
              </span>
              <button
                type="button"
                onClick={() => setShowNoCost((value) => !value)}
                className="inline-flex items-center gap-1 whitespace-nowrap py-1 font-medium text-primary hover:underline max-sm:ml-7"
              >
                Какие товары
                <ChevronDown className={cn("size-4 transition-transform", showNoCost && "rotate-180")} />
              </button>
            </div>
          ) : null}
          {showNoCost ? (
            <div className="border-t border-amber-200 bg-white/70 px-4 py-2">
              <table className="w-full text-[13px] text-slate-700">
                <tbody>
                  {profit.noCost.items.map((item) => (
                    <tr key={item.key} className="border-b border-dashed last:border-0">
                      <td className="py-1.5">
                        {item.name}
                        {item.label ? <span className="ml-1 text-muted-foreground">{item.label}</span> : null}
                      </td>
                      <td className="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums text-muted-foreground">
                        {item.quantity.toLocaleString("ru-RU")} шт
                      </td>
                      <td className="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums sm:w-28">{plain(item.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {profit.noCost.more > 0 ? <p className="pt-1 text-xs text-muted-foreground">и ещё {profit.noCost.more}</p> : null}
              <p className="mt-2 text-xs text-muted-foreground">
                Закупочная цена появляется с приходом от поставщика. Для уже проданного она не пересчитается — проверьте цены в следующих
                приходах.
              </p>
            </div>
          ) : null}
        </Card>
      ) : null}

      {/* On a small laptop the two halves are equal: the tables on the right need the width more than the list. */}
      <div className="grid items-start gap-3 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden p-0">
          <h3 className="flex items-center gap-2 px-4 pb-2 pt-4 text-sm font-semibold">
            <TrendingUp className="size-4" />
            Как получилась прибыль
          </h3>
          <Row
            label="Продажи"
            note={`${profit.salesCount} ${plural(profit.salesCount, "чек или заказ", "чека и заказа", "чеков и заказов")}`}
            value={profit.sales}
          />
          {profit.manualSales !== 0 ? <Row label="Выручка без чеков" note="внесена в «Операциях»" value={profit.manualSales} /> : null}
          <Row
            label="Возвраты"
            note={
              profit.returnsCount ? `${profit.returnsCount} ${plural(profit.returnsCount, "возврат", "возврата", "возвратов")}` : undefined
            }
            value={profit.returns}
            tone="minus"
          />
          <Row label="Выручка" value={profit.revenue} strong />
          <Row label="Себестоимость проданного" note="по закупочной цене" value={profit.cost} tone="minus" />
          <Row
            label="Валовая прибыль"
            note={grossShare === null ? undefined : `${percentText(grossShare)} выручки${shareNote}`}
            value={profit.gross}
            strong
          />
          <Row label="Расходы" note="из «Операций»" value={profit.expenses} tone="minus" sub={profit.expenseLines} />
          <Row label="Списания и недостачи товара" note="по себестоимости" value={profit.losses} tone="minus" sub={profit.lossLines} />
          <Row
            label="Прочие доходы"
            note={profit.otherIncomeLines.length === 1 ? profit.otherIncomeLines[0].name.toLowerCase() : undefined}
            value={profit.otherIncome}
            tone="plus"
            sub={profit.otherIncomeLines}
          />
          <div className="p-4">
            <div
              className={cn(
                "flex items-center justify-between rounded-lg border px-4 py-3",
                profit.profit >= 0 ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50",
              )}
            >
              <b className="text-sm">Прибыль</b>
              <b className={cn("text-xl tabular-nums", profit.profit >= 0 ? "text-emerald-700" : "text-red-600")}>{sign(profit.profit)}</b>
            </div>
          </div>
        </Card>

        <div className="space-y-3">
          <Card className="overflow-hidden p-0">
            <div className="flex items-baseline justify-between gap-3 px-4 pb-2 pt-4">
              <h3 className="text-sm font-semibold">По точкам и каналам</h3>
              <span className="text-xs text-muted-foreground">валовая прибыль</span>
            </div>
            {profit.byPlace.length === 0 ? (
              <p className="px-4 pb-6 pt-2 text-center text-sm text-muted-foreground">За месяц продаж нет.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 text-left font-semibold">Где продали</th>
                    <th className="px-2 py-2 text-right font-semibold">Выручка</th>
                    <th className="py-2 pl-2 pr-4 text-right font-semibold sm:px-2">Валовая</th>
                    <th className="hidden px-4 py-2 text-right font-semibold sm:table-cell">%</th>
                  </tr>
                </thead>
                <tbody>
                  {profit.byPlace.map((place) => (
                    <tr key={place.key} className="border-t">
                      <td className="px-4 py-2 [overflow-wrap:anywhere]">
                        {place.name}
                        <span className="block text-[11px] text-muted-foreground">
                          {place.note ? `${place.note} · ` : ""}
                          {place.count}{" "}
                          {place.key === "manual"
                            ? plural(place.count, "запись", "записи", "записей")
                            : plural(place.count, "продажа", "продажи", "продаж")}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{plain(place.revenue)}</td>
                      <td className="whitespace-nowrap py-2 pl-2 pr-4 text-right tabular-nums sm:px-2">
                        {place.gross === null ? "—" : plain(place.gross)}
                        {/* A phone has no «%» column: the share stands under the profit. */}
                        {place.gross === null ? null : (
                          <span className="block text-[11px] text-muted-foreground sm:hidden">{percentText(percent(place.gross, place.revenue))}</span>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-4 py-2 text-right tabular-nums text-muted-foreground sm:table-cell">
                        {place.gross === null ? "—" : percentText(percent(place.gross, place.revenue))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="flex items-baseline justify-between gap-3 px-4 pb-2 pt-4">
              <h3 className="text-sm font-semibold">Больше всего заработали на</h3>
              <span className="text-xs text-muted-foreground">валовая прибыль</span>
            </div>
            {profit.topGoods.length === 0 ? (
              <p className="px-4 pb-6 pt-2 text-center text-sm text-muted-foreground">За месяц продаж нет.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 text-left font-semibold">Товар</th>
                    <th className="hidden px-2 py-2 text-right font-semibold sm:table-cell">Продано</th>
                    <th className="hidden px-2 py-2 text-right font-semibold sm:table-cell">Выручка</th>
                    <th className="px-4 py-2 text-right font-semibold">Валовая</th>
                  </tr>
                </thead>
                <tbody>
                  {profit.topGoods.map((item) => (
                    <tr key={item.key} className="border-t">
                      <td className="px-4 py-2 [overflow-wrap:anywhere]">
                        {item.name}
                        {item.noCost ? (
                          <span
                            className="ml-1.5 rounded bg-amber-100 px-1 py-px text-[10px] font-medium text-amber-800"
                            title="Часть продана без закупочной цены"
                          >
                            нет цены
                          </span>
                        ) : null}
                        {/* A phone keeps the name and the profit; how many and for how much go under the name. */}
                        <span className="block text-[11px] text-muted-foreground sm:hidden">
                          {item.quantity.toLocaleString("ru-RU")} шт · выручка {plain(item.revenue)}
                        </span>
                      </td>
                      <td className="hidden whitespace-nowrap px-2 py-2 text-right tabular-nums sm:table-cell">{item.quantity.toLocaleString("ru-RU")}</td>
                      <td className="hidden whitespace-nowrap px-2 py-2 text-right tabular-nums sm:table-cell">{plain(item.revenue)}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{plain(item.gross)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          {empty ? null : (
            <p className="px-1 text-xs text-muted-foreground">
              Продажа считается в месяце, когда товар отдали покупателю; продажа в долг — уже выручка. Оплата поставщику — не расход: товар
              уходит в себестоимость, когда продан.
            </p>
          )}
        </div>
      </div>
    </>
  );
}
