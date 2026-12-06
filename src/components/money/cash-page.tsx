"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Banknote, Building2, CreditCard, MoreHorizontal, Wallet } from "lucide-react";

import { CancelOperationDialog, OpeningDialog } from "@/components/money/money-dialogs";
import { Notice, OperationsTable, PlaceDot, money, timeOf } from "@/components/money/money-parts";
import { OperationDialog } from "@/components/money/operation-dialog";
import { ShiftDialog } from "@/components/money/shift-dialog";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PLACE_HINTS, PLACE_LABELS, type CashDesk, type CashPageData, type OperationKind, type OperationRow, type PlaceSummary } from "@/modules/money/types";

type Dialog =
  | { type: "operation"; kind: OperationKind }
  | { type: "shift"; desk: CashDesk; mode: "open" | "close" }
  | { type: "cancel"; row: OperationRow }
  | { type: "opening" }
  | null;

function Today({ income, expense }: { income: number; expense: number }) {
  return (
    <div className="text-xs text-muted-foreground">
      Сегодня <span className="font-semibold text-emerald-700">+{money(income)}</span>
      {expense ? (
        <>
          {" "}
          · <span className="font-semibold text-red-600">−{money(expense)}</span>
        </>
      ) : null}
    </div>
  );
}

function PlaceCard({
  icon: Icon,
  tone,
  title,
  hint,
  balance,
  unit,
  children,
  foot,
}: {
  icon: typeof Wallet;
  tone: string;
  title: string;
  hint: string;
  balance: number;
  unit: string;
  children?: React.ReactNode;
  foot?: React.ReactNode;
}) {
  return (
    <Card className="flex min-w-0 flex-col p-4">
      <div className="flex items-center gap-3">
        <span className={cn("flex size-9 items-center justify-center rounded-lg", tone)}>
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0">
          <b className="block text-sm">{title}</b>
          <small className="block truncate text-xs text-muted-foreground">{hint}</small>
        </div>
      </div>
      {/* Three cards across a tablet are narrow: a smaller figure there, so that millions still fit. */}
      <div className="mt-3 whitespace-nowrap text-2xl font-semibold tabular-nums md:text-xl lg:text-2xl">
        {money(balance)}
        <i className="ml-1 text-sm font-normal not-italic text-muted-foreground">{unit}</i>
      </div>
      <div className="mt-3 flex-1 space-y-2">{children}</div>
      {foot ? <div className="mt-3 border-t pt-2 text-xs text-muted-foreground">{foot}</div> : null}
    </Card>
  );
}

function DeskRow({ desk, onShift }: { desk: CashDesk; onShift: (desk: CashDesk, mode: "open" | "close") => void }) {
  return (
    <div className="rounded-lg border px-3 py-2">
      <div className="flex items-start justify-between gap-2 text-sm">
        <span className="line-clamp-2 min-w-0 font-medium">
          {desk.warehouseName}
          {desk.archived ? <span className="ml-1 text-xs font-normal text-muted-foreground">(в архиве)</span> : null}
        </span>
        <b className="whitespace-nowrap tabular-nums">{money(desk.balance)}</b>
      </div>
      {/* In a narrow card the shift button drops under the status and takes the whole line instead of covering it. */}
      <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
        {desk.openShift ? (
          <>
            <span className="flex min-w-0 flex-[999_1_6.5rem] items-center gap-2">
              <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
              <span className="min-w-0 leading-tight">
                Смена с {timeOf(desk.openShift.openedAt)}
                <span className="block truncate">{desk.openShift.openedByName}</span>
              </span>
            </span>
            <Button size="sm" variant="outline" className="h-9 grow px-3 text-xs sm:h-7 sm:px-2" onClick={() => onShift(desk, "close")}>
              Закрыть смену
            </Button>
          </>
        ) : desk.shiftsEnabled ? (
          <>
            <span className="flex min-w-0 flex-[999_1_6.5rem] items-center gap-2">
              <span className="size-2 shrink-0 rounded-full bg-amber-500" />
              <span className="min-w-0 leading-tight">
                Смена закрыта
                {desk.lastShift && desk.lastShift.difference !== 0 ? (
                  <span
                    className={cn("block truncate", desk.lastShift.difference < 0 ? "text-red-600" : "text-emerald-700")}
                    title={`Прошлая смена: ${desk.lastShift.difference < 0 ? "недостача" : "излишек"} ${money(Math.abs(desk.lastShift.difference))}`}
                  >
                    {desk.lastShift.difference < 0 ? "недостача" : "излишек"} {money(Math.abs(desk.lastShift.difference))}
                  </span>
                ) : null}
              </span>
            </span>
            {!desk.archived ? (
              <Button size="sm" className="h-9 grow px-3 text-xs sm:h-7 sm:px-2" onClick={() => onShift(desk, "open")}>
                Открыть смену
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span className="size-2 rounded-full bg-slate-300" />
            Без смен
          </>
        )}
      </div>
    </div>
  );
}

function MethodRows({ place }: { place: PlaceSummary }) {
  if (place.todayByMethod.length === 0) return null;
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Пришло сегодня — как платили</div>
      {place.todayByMethod.map((item) => (
        <div key={item.name} className="flex items-center justify-between gap-2 text-sm">
          <span className="flex min-w-0 items-center gap-1.5">
            <PlaceDot place={place.place} />
            <span className="truncate">{item.name}</span>
          </span>
          <b className="whitespace-nowrap tabular-nums text-emerald-700">+{money(item.amount)}</b>
        </div>
      ))}
    </div>
  );
}

export function CashPage({ data }: { data: CashPageData }) {
  const router = useRouter();
  const unit = currencyLabel(data.currency);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const cashTotal = data.desks.reduce((total, desk) => total + desk.balance, 0);
  const cashIn = data.desks.reduce((total, desk) => total + desk.todayIn, 0);
  const cashOut = data.desks.reduce((total, desk) => total + desk.todayOut, 0);
  const cashless = data.places?.find((place) => place.place === "cashless");
  const bank = data.places?.find((place) => place.place === "bank");
  const now = new Date();
  const stamp = `на ${now.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Asia/Bishkek" })}, ${timeOf(now.toISOString())}`;

  function done(text: string) {
    setDialog(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  }

  // A phone: the buttons share one row at equal width with «⋯» at its end. A column may be narrower than a
  // button likes — its words then take from its padding (under 380 px the icons go, so the words still fit).
  // From 640 both wrappers dissolve and the buttons sit in the header's own row as before.
  const phoneButton = "gap-1.5 max-[379px]:[&>svg]:hidden sm:gap-2";
  const actions = (
    <div className="flex gap-2 sm:contents">
      <div className="grid min-w-0 flex-1 grid-flow-col auto-cols-fr gap-2 sm:contents">
        <Button variant="outline" className={cn(phoneButton, "text-emerald-700")} onClick={() => setDialog({ type: "operation", kind: "in" })}>
          <ArrowDownLeft />
          Приход
        </Button>
        <Button variant="outline" className={cn(phoneButton, "text-red-600")} onClick={() => setDialog({ type: "operation", kind: "out" })}>
          <ArrowUpRight />
          Расход
        </Button>
        {data.form.canTransfer ? (
          <Button className={phoneButton} onClick={() => setDialog({ type: "operation", kind: "transfer" })}>
            <ArrowLeftRight />
            Перевод
          </Button>
        ) : null}
      </div>
      {data.rights.manage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="shrink-0" aria-label="Ещё действия">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuItem onSelect={() => setDialog({ type: "opening" })}>
              <Wallet className="size-4" />
              Начальный остаток
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
  // The figures on the left: a column beside the three places only on a wide screen; narrower, a row above them.
  const statCards = (data.total !== null ? 1 : 0) + 1 + (data.debt ? 1 : 0);
  const statColumn = data.places ? "min-[1440px]:grid-cols-1" : "lg:grid-cols-1";

  return (
    <div className="space-y-4">
      <PageHeader
        title="Касса"
        badge={<span className="text-sm text-muted-foreground">{stamp}</span>}
        description="Деньги лежат в трёх местах: наличные — в кассе каждой точки, безналичные и расчётный счёт."
        hint={
          <p>
            MKassa, карта, перевод по номеру — это способ оплаты, своего остатка у него нет: деньги ложатся в безналичные.
            Операцию нельзя исправить или удалить — только отменить обратной строкой.
          </p>
        }
        action={actions}
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className={cn("grid gap-3", data.places ? "min-[1440px]:grid-cols-[220px_minmax(0,1fr)]" : "lg:grid-cols-[220px_minmax(0,1fr)]")}>
        <div className={cn("grid content-start gap-3", statCards > 1 && "grid-cols-2", statCards === 3 && "sm:grid-cols-3", statCards > 1 && statColumn)}>
          {data.total !== null ? (
            // Three figures on a phone: the total takes the whole row, the other two share the next one.
            <Card className={cn("border-primary/30 bg-primary/5 p-4", statCards === 3 && "max-sm:col-span-2")}>
              <small className="text-xs text-muted-foreground">Всего денег</small>
              <b className="block whitespace-nowrap text-2xl font-semibold tabular-nums">{money(data.total)}</b>
              <span className="text-xs text-muted-foreground">{unit}, во всех трёх местах</span>
            </Card>
          ) : null}
          <Card className="p-4">
            <small className="text-xs text-muted-foreground">Сегодня</small>
            {/* In half a phone's width two long sums go one under the other, never cut inside a number. */}
            <b className="flex flex-wrap gap-x-1.5 text-base font-semibold tabular-nums">
              <span className="whitespace-nowrap">
                <span className="text-emerald-700">+{money(data.todayIn)}</span> ·
              </span>
              <span className="whitespace-nowrap text-red-600">−{money(data.todayOut)}</span>
            </b>
            <span className="text-xs text-muted-foreground">{data.places ? "пришло · ушло, без переводов" : "пришло · ушло в вашей кассе"}</span>
          </Card>
          {data.debt ? (
            <Link href="/dashboard/suppliers" className="block">
              <Card className="h-full border-red-100 p-4 transition-colors hover:bg-red-50/40">
                <small className="text-xs text-muted-foreground">Должны поставщикам</small>
                <b className={cn("block whitespace-nowrap text-xl font-semibold tabular-nums sm:text-2xl", data.debt.total > 0 && "text-red-600")}>
                  {money(data.debt.total)}
                </b>
                <span className="text-xs text-muted-foreground">
                  {data.debt.overdue > 0
                    ? `просрочено ${money(data.debt.overdue)}${data.debt.overdueName ? ` · «${data.debt.overdueName}»` : ""}`
                    : data.debt.total > 0
                      ? "без просрочки"
                      : "долгов нет"}
                </span>
              </Card>
            </Link>
          ) : null}
        </div>

        <div className={cn("grid gap-3", data.places && "md:grid-cols-3")}>
          <PlaceCard
            icon={Banknote}
            tone="bg-emerald-50 text-emerald-700"
            title={PLACE_LABELS.cash}
            hint={data.places ? PLACE_HINTS.cash : "касса вашей точки"}
            balance={cashTotal}
            unit={unit}
            foot={data.desks.length === 0 ? "Точек пока нет: касса появится у каждой точки." : null}
          >
            <Today income={cashIn} expense={cashOut} />
            {data.desks.map((desk) => (
              <DeskRow key={desk.warehouseId} desk={desk} onShift={(item, mode) => setDialog({ type: "shift", desk: item, mode })} />
            ))}
          </PlaceCard>

          {cashless ? (
            <PlaceCard
              icon={CreditCard}
              tone="bg-violet-50 text-violet-700"
              title={PLACE_LABELS.cashless}
              hint={PLACE_HINTS.cashless}
              balance={cashless.balance}
              unit={unit}
              foot="У способа оплаты нет своего остатка — всё здесь."
            >
              <Today income={cashless.todayIn} expense={cashless.todayOut} />
              <MethodRows place={cashless} />
            </PlaceCard>
          ) : null}

          {bank ? (
            <PlaceCard
              icon={Building2}
              tone="bg-blue-50 text-blue-700"
              title={PLACE_LABELS.bank}
              hint={PLACE_HINTS.bank}
              balance={bank.balance}
              unit={unit}
              foot="Сдали выручку в банк — это «Перевод» из кассы."
            >
              <Today income={bank.todayIn} expense={bank.todayOut} />
              <MethodRows place={bank} />
            </PlaceCard>
          ) : null}
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="flex items-center px-4 py-3">
          <b className="text-[15px]">Последние операции</b>
          <Link href="/dashboard/money/operations" className="ml-auto text-sm text-primary hover:underline">
            Все операции →
          </Link>
        </div>
        <OperationsTable
          rows={data.recent}
          today={data.today}
          withNumber={false}
          canCancel={data.rights.cancel}
          onCancel={(row) => setDialog({ type: "cancel", row })}
          empty="Операций пока нет. Начните с «Приход» — или внесите начальный остаток."
        />
      </Card>

      {dialog?.type === "operation" ? (
        <OperationDialog form={data.form} currency={data.currency} initialKind={dialog.kind} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.type === "shift" ? (
        <ShiftDialog
          warehouseId={dialog.desk.warehouseId}
          warehouseName={dialog.desk.warehouseName}
          mode={dialog.mode}
          currency={data.currency}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog?.type === "cancel" ? <CancelOperationDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.type === "opening" ? (
        <OpeningDialog places={data.form.placeOptions} today={data.today} currency={data.currency} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </div>
  );
}
