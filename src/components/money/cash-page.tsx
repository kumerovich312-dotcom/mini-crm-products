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
      <div className="mt-3 text-2xl font-semibold tabular-nums">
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
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="truncate font-medium">
          {desk.warehouseName}
          {desk.archived ? <span className="ml-1 text-xs font-normal text-muted-foreground">(в архиве)</span> : null}
        </span>
        <b className="tabular-nums">{money(desk.balance)}</b>
      </div>
      <div className="mt-1 flex min-h-7 items-center gap-2 text-xs text-muted-foreground">
        {desk.openShift ? (
          <>
            <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
            <span className="min-w-0 flex-1 leading-tight">
              Смена с {timeOf(desk.openShift.openedAt)}
              <span className="block truncate">{desk.openShift.openedByName}</span>
            </span>
            <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs" onClick={() => onShift(desk, "close")}>
              Закрыть смену
            </Button>
          </>
        ) : desk.shiftsEnabled ? (
          <>
            <span className="size-2 shrink-0 rounded-full bg-amber-500" />
            <span className="min-w-0 flex-1 leading-tight">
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
            {!desk.archived ? (
              <Button size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => onShift(desk, "open")}>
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
          <span className="flex items-center gap-1.5 truncate">
            <PlaceDot place={place.place} />
            {item.name}
          </span>
          <b className="tabular-nums text-emerald-700">+{money(item.amount)}</b>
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

  const actions = (
    <>
      <Button variant="outline" className="text-emerald-700" onClick={() => setDialog({ type: "operation", kind: "in" })}>
        <ArrowDownLeft />
        Приход
      </Button>
      <Button variant="outline" className="text-red-600" onClick={() => setDialog({ type: "operation", kind: "out" })}>
        <ArrowUpRight />
        Расход
      </Button>
      {data.form.canTransfer ? (
        <Button onClick={() => setDialog({ type: "operation", kind: "transfer" })}>
          <ArrowLeftRight />
          Перевод
        </Button>
      ) : null}
      {data.rights.manage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="Ещё действия">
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
    </>
  );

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

      <div className={cn("grid gap-3", data.places ? "lg:grid-cols-[220px_repeat(3,minmax(0,1fr))]" : "lg:grid-cols-[220px_minmax(0,1fr)]")}>
        <div className="grid content-start gap-3">
          {data.total !== null ? (
            <Card className="border-primary/30 bg-primary/5 p-4">
              <small className="text-xs text-muted-foreground">Всего денег</small>
              <b className="block text-2xl font-semibold tabular-nums">{money(data.total)}</b>
              <span className="text-xs text-muted-foreground">{unit}, во всех трёх местах</span>
            </Card>
          ) : null}
          <Card className="p-4">
            <small className="text-xs text-muted-foreground">Сегодня</small>
            <b className="block text-base font-semibold tabular-nums">
              <span className="text-emerald-700">+{money(data.todayIn)}</span> · <span className="text-red-600">−{money(data.todayOut)}</span>
            </b>
            <span className="text-xs text-muted-foreground">{data.places ? "пришло · ушло, без переводов" : "пришло · ушло в вашей кассе"}</span>
          </Card>
          {data.debt ? (
            <Link href="/dashboard/suppliers" className="block">
              <Card className="border-red-100 p-4 transition-colors hover:bg-red-50/40">
                <small className="text-xs text-muted-foreground">Должны поставщикам</small>
                <b className={cn("block text-2xl font-semibold tabular-nums", data.debt.total > 0 && "text-red-600")}>{money(data.debt.total)}</b>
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
