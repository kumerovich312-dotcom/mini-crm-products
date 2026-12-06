"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, Coins, Lock, Wallet } from "lucide-react";

import { Notice } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { CloseMonthDialog, PayDialog } from "@/components/payroll/pay-dialog";
import { Avatar, MonthTabs, SchemeChips, money, signedMoney } from "@/components/payroll/payroll-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { monthLower, monthSince, plural, type PayrollMonthData } from "@/modules/payroll/types";

/** The figure of a stat card: smaller on a phone, where the cards go two per row, and never wrapped. */
const STAT_NUMBER = "block whitespace-nowrap text-xl font-semibold tabular-nums sm:text-2xl";

function printedAt(iso: string) {
  return new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bishkek" });
}

export function PayrollMonth({ data }: { data: PayrollMonthData }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<{ type: "pay"; employeeId: string | null } | { type: "close" } | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const name = monthLower(data.month, data.today);
  const open = (month: string) => router.push(`/dashboard/payroll?month=${month}`);
  const rows = data.rows;
  const canClose = data.rights.close && data.status === "open";
  const carryRows = rows.filter((row) => Math.abs(row.carry) >= 0.005);

  const statusNote =
    data.status === "closed"
      ? `${name} закрыт${data.closed ? ` ${printedAt(data.closed.at)} · ${data.closed.byName}` : ""}: суммы не меняются, долг можно выплатить`
      : data.status === "open"
        ? `${name} не закрыт: табель, премии и штрафы ещё можно поправить`
        : `${name} идёт: суммы растут вместе со сменами, выручкой и продажами`;

  const done = (text: string) => {
    setDialog(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Зарплата"
        description="Считается сама: схема оплаты × табель + премии и штрафы. Видно, сколько начислено, сколько уже выдали и сколько осталось."
        hint={
          <p>
            Недоплата переходит в следующий месяц. Выплата — обычный расход «Зарплата» в «Операциях»: отменяется как любая операция. Закрытый месяц не
            пересчитывается.
          </p>
        }
        action={
          <>
            <Button variant="outline" asChild>
              <Link href={`/dashboard/timesheet?month=${data.month}`}>
                <CalendarDays />
                {/* Three buttons with full text do not fit one row of a phone: the two secondary ones get shorter. */}
                <span className={cn(canClose && "max-sm:sr-only")}>Табель</span>
              </Link>
            </Button>
            {canClose ? (
              <Button variant="outline" onClick={() => setDialog({ type: "close" })} disabled={data.closeBlocked !== null} title={data.closeBlocked ?? undefined}>
                <Lock />
                <span>
                  Закрыть<span className="max-sm:hidden"> {name}</span>
                </span>
              </Button>
            ) : null}
            {data.rights.pay ? (
              <Button onClick={() => setDialog({ type: "pay", employeeId: null })}>
                <Wallet />
                Выплатить
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <MonthTabs tabs={data.tabs} month={data.month} today={data.today} onOpen={open} />
        <span className="text-xs text-muted-foreground">{statusNote}</span>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-3 sm:p-4">
          <small className="block truncate text-xs text-muted-foreground">Начислено за {name}</small>
          <b className={STAT_NUMBER}>{money(data.totals.accrued)}</b>
          <span className="block truncate text-xs text-muted-foreground">
            {rows.length} {plural(rows.length, "сотрудник", "сотрудника", "сотрудников")}
          </span>
        </Card>
        <Card className="p-3 sm:p-4">
          <small className="block truncate text-xs text-muted-foreground">Уже выплачено</small>
          <b className={STAT_NUMBER}>{money(data.totals.paid)}</b>
          <span className="block truncate text-xs text-muted-foreground">{data.totals.advances > 0 ? `из них авансы ${money(data.totals.advances)}` : "за этот месяц"}</span>
        </Card>
        <Card className="p-3 sm:p-4">
          <small className="block truncate text-xs text-muted-foreground">С прошлых месяцев</small>
          <b className={STAT_NUMBER}>{signedMoney(data.totals.carry)}</b>
          <span className="block truncate text-xs text-muted-foreground">
            {carryRows.length === 0
              ? "долгов нет"
              : carryRows.length === 1
                ? `${carryRows[0].carry > 0 ? "не доплатили" : "переплата"}: ${carryRows[0].fullName}`
                : `у ${carryRows.length} сотрудников`}
          </span>
        </Card>
        <Card className="border-primary/30 bg-primary/5 p-3 sm:p-4">
          <small className="block truncate text-xs text-muted-foreground">Осталось выплатить</small>
          <b className={cn(STAT_NUMBER, "text-blue-900")}>{money(data.totals.due)}</b>
          <span className="block truncate text-xs text-muted-foreground">{data.unit}</span>
        </Card>
      </div>

      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span className="mb-3 flex size-11 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <Coins className="size-5" />
            </span>
            <h3 className="font-semibold">В {name} зарплату не считали</h3>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              Задайте, как платите: откройте сотрудника → вкладка «Зарплата» → «Задать». Оклад, оплата за выход, процент от выручки или сдельно.
            </p>
            <Button variant="outline" className="mt-4" asChild>
              <Link href="/dashboard/staff">К сотрудникам</Link>
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            {/* The name, «к выплате» and the way to pay are always in sight. The other columns come as the window
                grows: «начислено» from 640 px, the timesheet and «выплачено» from 1024, the scheme from 1400. Until
                then their figures are a line under the name; the scheme is in the employee's own page. */}
            <table className="w-full text-sm">
              <thead>
                <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium sm:px-4">Сотрудник</th>
                  <th className="hidden px-3 py-2.5 font-medium min-[1400px]:table-cell">Как платим</th>
                  <th className="hidden px-3 py-2.5 font-medium lg:table-cell">Табель</th>
                  <th className="hidden px-3 py-2.5 text-right font-medium sm:table-cell">Начислено</th>
                  <th className="hidden px-3 py-2.5 text-right font-medium lg:table-cell">Выплачено</th>
                  <th className="px-2 py-2.5 text-right font-medium sm:px-3">К выплате</th>
                  <th className="w-11 py-2.5 pl-0 pr-2 sm:w-28 sm:px-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const sub = [row.bonuses ? `премия ${signedMoney(row.bonuses)}` : null, row.fines ? `штрафы ${signedMoney(row.fines)}` : null].filter(Boolean);
                  return (
                    <tr key={row.employeeId} className="border-b last:border-0 hover:bg-slate-50/60">
                      <td className="px-3 py-2.5 sm:px-4">
                        <Link href={`/dashboard/payroll/${row.employeeId}?month=${data.month}`} className="flex items-center gap-2.5 sm:min-w-[190px]">
                          <Avatar name={row.fullName} className="max-sm:hidden" />
                          <span className="min-w-0">
                            <b className="line-clamp-2 font-semibold [overflow-wrap:anywhere] hover:text-primary">{row.fullName}</b>
                            <small className="hidden truncate text-xs text-muted-foreground sm:block">
                              {[row.position, row.pointName].filter(Boolean).join(" · ") || "—"}
                            </small>
                            {/* &nbsp;: a sum stays on one line with its word. */}
                            <small className="block text-xs text-muted-foreground lg:hidden">
                              {row.tabel}
                              {row.tabelNote ? `, ${row.tabelNote}` : ""}
                              <span className="sm:hidden"> · начислено&nbsp;{money(row.accrued)}</span>
                              {row.paid !== 0 ? <> · выплачено&nbsp;{money(row.paid)}</> : null}
                            </small>
                          </span>
                        </Link>
                      </td>
                      <td className="hidden max-w-56 px-3 py-2.5 min-[1400px]:table-cell">
                        <SchemeChips chips={row.chips} />
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 lg:table-cell">
                        {row.tabel}
                        {row.tabelNote ? <small className="block text-xs text-muted-foreground">{row.tabelNote}</small> : null}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell">
                        <b className="font-semibold">{money(row.accrued)}</b>
                        {/* One line each: «штрафы −300» is not to be torn in two. */}
                        {sub.map((item) => (
                          <small key={item} className="block text-xs text-muted-foreground">
                            {item}
                          </small>
                        ))}
                      </td>
                      <td className={cn("hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums lg:table-cell", row.paid === 0 && "text-slate-400")}>
                        {row.paid === 0 ? "—" : money(row.paid)}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums sm:px-3">
                        <b className={cn("text-[15px] font-semibold", row.due < 0 && "text-amber-700")}>{money(row.due)}</b>
                        {Math.abs(row.carry) >= 0.005 ? (
                          <small className="block whitespace-nowrap text-xs text-muted-foreground max-sm:whitespace-normal">
                            <span className="whitespace-nowrap">{signedMoney(row.carry)}</span>{" "}
                            {row.carry > 0 && row.carryFrom ? monthSince(row.carryFrom) : "с прошлых месяцев"}
                          </small>
                        ) : null}
                      </td>
                      <td className="py-2.5 pl-0 pr-2 text-right sm:px-3">
                        {data.rights.pay && row.due > 0 ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="max-sm:size-9 max-sm:px-0"
                            aria-label={`Выплатить: ${row.fullName}`}
                            onClick={() => setDialog({ type: "pay", employeeId: row.employeeId })}
                          >
                            <Wallet className="sm:hidden" />
                            <span className="max-sm:hidden">Выплатить</span>
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t bg-slate-50 px-4 py-2.5 text-sm">
          <span>
            Итого: начислено <b className="tabular-nums">{money(data.totals.accrued)}</b>
          </span>
          <span>
            выплачено <b className="tabular-nums">{money(data.totals.paid)}</b>
          </span>
          <span>
            к выплате <b className="tabular-nums text-blue-800">{money(data.totals.due)}</b>
          </span>
          {data.withoutScheme.length > 0 ? (
            <span className="ml-auto text-xs text-muted-foreground">
              Не в списке — нет схемы оплаты:{" "}
              {data.withoutScheme.map((item, index) => (
                <span key={item.id}>
                  {index > 0 ? ", " : ""}
                  <Link href={`/dashboard/staff/${item.id}?tab=salary`} className="underline-offset-2 hover:text-primary hover:underline">
                    {item.fullName}
                  </Link>
                  {item.isOwner ? " (владелец)" : ""}
                </span>
              ))}
            </span>
          ) : null}
        </div>
      </Card>

      {dialog?.type === "pay" ? (
        <PayDialog
          month={data.month}
          employeeId={dialog.employeeId}
          initialKind={data.status === "current" ? "advance" : "salary"}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog?.type === "close" ? (
        <CloseMonthDialog month={data.month} rows={rows} unit={data.unit} today={data.today} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </div>
  );
}
