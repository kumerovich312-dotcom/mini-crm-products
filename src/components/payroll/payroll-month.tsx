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
                Табель
              </Link>
            </Button>
            {data.rights.close && data.status === "open" ? (
              <Button variant="outline" onClick={() => setDialog({ type: "close" })} disabled={data.closeBlocked !== null} title={data.closeBlocked ?? undefined}>
                <Lock />
                Закрыть {name}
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

      <div className="grid gap-3 md:grid-cols-4">
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Начислено за {name}</small>
          <b className="block text-2xl font-semibold tabular-nums">{money(data.totals.accrued)}</b>
          <span className="text-xs text-muted-foreground">
            {rows.length} {plural(rows.length, "сотрудник", "сотрудника", "сотрудников")}
          </span>
        </Card>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">Уже выплачено</small>
          <b className="block text-2xl font-semibold tabular-nums">{money(data.totals.paid)}</b>
          <span className="text-xs text-muted-foreground">{data.totals.advances > 0 ? `из них авансы ${money(data.totals.advances)}` : "за этот месяц"}</span>
        </Card>
        <Card className="p-4">
          <small className="text-xs text-muted-foreground">С прошлых месяцев</small>
          <b className="block text-2xl font-semibold tabular-nums">{signedMoney(data.totals.carry)}</b>
          <span className="block truncate text-xs text-muted-foreground">
            {carryRows.length === 0
              ? "долгов нет"
              : carryRows.length === 1
                ? `${carryRows[0].carry > 0 ? "не доплатили" : "переплата"}: ${carryRows[0].fullName}`
                : `у ${carryRows.length} сотрудников`}
          </span>
        </Card>
        <Card className="border-primary/30 bg-primary/5 p-4">
          <small className="text-xs text-muted-foreground">Осталось выплатить</small>
          <b className="block text-2xl font-semibold tabular-nums text-blue-900">{money(data.totals.due)}</b>
          <span className="text-xs text-muted-foreground">{data.unit}</span>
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
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b bg-slate-50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">Сотрудник</th>
                  <th className="px-3 py-2.5 font-medium">Как платим</th>
                  <th className="px-3 py-2.5 font-medium">Табель</th>
                  <th className="px-3 py-2.5 text-right font-medium">Начислено</th>
                  <th className="px-3 py-2.5 text-right font-medium">Выплачено</th>
                  <th className="px-3 py-2.5 text-right font-medium">К выплате</th>
                  <th className="w-28 px-3 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const sub = [row.bonuses ? `премия ${signedMoney(row.bonuses)}` : null, row.fines ? `штрафы ${signedMoney(row.fines)}` : null].filter(Boolean);
                  return (
                    <tr key={row.employeeId} className="border-b last:border-0 hover:bg-slate-50/60">
                      <td className="px-4 py-2.5">
                        <Link href={`/dashboard/payroll/${row.employeeId}?month=${data.month}`} className="flex min-w-[190px] items-center gap-2.5">
                          <Avatar name={row.fullName} />
                          <span className="min-w-0">
                            <b className="block truncate font-semibold hover:text-primary">{row.fullName}</b>
                            <small className="block truncate text-xs text-muted-foreground">
                              {[row.position, row.pointName].filter(Boolean).join(" · ") || "—"}
                            </small>
                          </span>
                        </Link>
                      </td>
                      <td className="max-w-56 px-3 py-2.5">
                        <SchemeChips chips={row.chips} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        {row.tabel}
                        {row.tabelNote ? <small className="block text-xs text-muted-foreground">{row.tabelNote}</small> : null}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        <b className="font-semibold">{money(row.accrued)}</b>
                        {sub.length ? <small className="block text-xs text-muted-foreground">{sub.join(" · ")}</small> : null}
                      </td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums", row.paid === 0 && "text-slate-400")}>{row.paid === 0 ? "—" : money(row.paid)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        <b className={cn("text-[15px] font-semibold", row.due < 0 && "text-amber-700")}>{money(row.due)}</b>
                        {Math.abs(row.carry) >= 0.005 ? (
                          <small className="block whitespace-nowrap text-xs text-muted-foreground">
                            {signedMoney(row.carry)} {row.carry > 0 && row.carryFrom ? monthSince(row.carryFrom) : "с прошлых месяцев"}
                          </small>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {data.rights.pay && row.due > 0 ? (
                          <Button size="sm" variant="outline" onClick={() => setDialog({ type: "pay", employeeId: row.employeeId })}>
                            Выплатить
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
