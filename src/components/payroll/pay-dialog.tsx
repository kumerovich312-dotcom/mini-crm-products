"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Check, Info, Loader2, Lock, Wallet } from "lucide-react";

import { PaySelect, payHint } from "@/components/money/operation-dialog";
import { Field } from "@/components/money/money-parts";
import { amountText, money } from "@/components/payroll/payroll-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { closePayrollMonth, loadPayForm, payPayroll } from "@/modules/payroll/payroll.actions";
import { operationNumber, type PayRef } from "@/modules/money/types";
import { monthLower, nextMonth, type EmployeeMonth, type MonthKey, type PayFormData, type PaymentKind } from "@/modules/payroll/types";

const typed = (value: string) => {
  const text = value.replace(/[\s  ]/g, "").replace(",", ".");
  return /^\d+(\.\d{1,2})?$/.test(text) ? Number(text) : 0;
};

type Line = { employeeId: string; fullName: string; due: number; note: string; on: boolean; amount: string };

function linesOf(form: PayFormData, kind: PaymentKind, only: string | null): Line[] {
  const rows = kind === "salary" ? form.salary : form.advance;
  return rows
    .filter((row) => !only || row.employeeId === only)
    .map((row) => ({
      employeeId: row.employeeId,
      fullName: row.fullName,
      due: row.due,
      note: row.note,
      on: row.suggested > 0,
      amount: row.suggested > 0 ? amountText(row.suggested) : "",
    }));
}

/** «Выплатить зарплату»: everyone at once or one person; each gets a «расход» of the category «Зарплата». */
export function PayDialog({
  month,
  employeeId = null,
  initialKind = "salary",
  onClose,
  onDone,
}: {
  month: MonthKey;
  employeeId?: string | null;
  initialKind?: PaymentKind;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [form, setForm] = useState<PayFormData | null>(null);
  const [kind, setKind] = useState<PaymentKind>(initialKind);
  const [lines, setLines] = useState<Line[]>([]);
  const [pay, setPay] = useState("");
  const [opDate, setOpDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let alive = true;
    loadPayForm(month).then((result) => {
      if (!alive) return;
      if (!result.ok) return setError(result.error);
      setForm(result.data);
      setOpDate(result.data.today);
      setPay(result.data.defaultPay ?? result.data.options[0]?.value ?? "");
      setLines(linesOf(result.data, initialKind, employeeId));
    });
    return () => {
      alive = false;
    };
  }, [month, employeeId, initialKind]);

  const chosen = lines.filter((line) => line.on && typed(line.amount) > 0);
  const total = Math.round(chosen.reduce((acc, line) => acc + typed(line.amount), 0) * 100) / 100;
  const option = form?.options.find((item) => item.value === pay);
  const unit = form?.unit ?? "";
  const target = form ? (kind === "salary" ? form.salaryMonth : form.advanceMonth) : month;
  const leftOut = kind === "salary" ? lines.filter((line) => !line.on && line.due > 0) : [];
  const single = employeeId !== null;

  function changeKind(next: PaymentKind) {
    if (!form) return;
    setKind(next);
    setError(null);
    setLines(linesOf(form, next, employeeId));
  }

  function setLine(id: string, patch: Partial<Line>) {
    setLines((current) => current.map((line) => (line.employeeId === id ? { ...line, ...patch } : line)));
  }

  function submit() {
    if (!form) return;
    setError(null);
    if (chosen.length === 0) return setError("Отметьте, кому выплатить, и укажите сумму.");
    if (!pay) return setError("Выберите, откуда платите.");
    startTransition(async () => {
      const result = await payPayroll({
        kind,
        month: target,
        pay,
        opDate,
        items: chosen.map((line) => ({ employeeId: line.employeeId, amount: line.amount })),
      });
      if (!result.ok) return setError(result.error);
      const numbers = result.data.numbers;
      const ops =
        numbers.length === 1
          ? `операция № ${operationNumber(numbers[0])}`
          : `операции № ${operationNumber(numbers[0])}–${operationNumber(numbers[numbers.length - 1])}`;
      onDone(
        `${kind === "salary" ? "Зарплата" : "Аванс"} за ${monthLower(target, form.today)}: ${money(result.data.total)} ${unit} — ` +
          `${result.data.count === 1 ? chosen[0].fullName : `${result.data.count} сотрудникам`}, ${ops}.`,
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className="flex size-8 items-center justify-center rounded-lg bg-red-50 text-red-600">
              <Wallet className="size-4" />
            </span>
            {single && lines[0] ? `Выплатить — ${lines[0].fullName}` : "Выплатить зарплату"}
          </DialogTitle>
          <DialogDescription>Каждому — отдельный расход «Зарплата» с его именем</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          {!form && !error ? (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Считаем, сколько к выплате…
            </div>
          ) : null}
          {form ? (
            <>
              <div className="grid grid-cols-2 rounded-lg border bg-slate-50 p-1 sm:inline-flex">
                {(
                  [
                    ["salary", `Зарплата за ${monthLower(form.salaryMonth, form.today)}`],
                    ["advance", `Аванс за ${monthLower(form.advanceMonth, form.today)}`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => changeKind(id)}
                    className={cn(
                      "rounded-md px-2 py-1 text-sm transition-colors sm:px-3",
                      kind === id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {lines.length === 0 ? (
                <p className="rounded-md bg-slate-50 px-3 py-2 text-muted-foreground">
                  {kind === "salary" ? "В этом месяце никому ничего не начислено." : "В этом месяце нет сотрудников со схемой оплаты."}
                </p>
              ) : (
                <div className="max-h-80 overflow-y-auto rounded-lg border">
                  {lines.map((line) => (
                    <div
                      key={line.employeeId}
                      className="grid grid-cols-[24px_minmax(0,1fr)_7rem] items-center gap-x-3 border-b px-3 py-2 last:border-0 sm:grid-cols-[24px_minmax(0,1fr)_auto_8.5rem]"
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={line.on}
                        aria-label={line.fullName}
                        onClick={() => setLine(line.employeeId, { on: !line.on })}
                        className={cn(
                          "flex size-5 items-center justify-center rounded-md border",
                          line.on ? "border-primary bg-primary text-white" : "border-slate-300 bg-white",
                        )}
                      >
                        {line.on ? <Check className="size-3.5" /> : null}
                      </button>
                      {/* On a phone the note goes under the name: four columns leave the name no room. */}
                      <span className="min-w-0">
                        <span className="line-clamp-2 [overflow-wrap:anywhere] sm:block sm:truncate">{line.fullName}</span>
                        <span className="block text-xs tabular-nums text-muted-foreground sm:hidden">{line.note}</span>
                      </span>
                      <span className="hidden text-right text-xs tabular-nums text-muted-foreground sm:block">{line.note}</span>
                      <div className={cn("flex h-9 items-center rounded-md border bg-white px-2.5 shadow-sm", !line.on && "opacity-50")}>
                        <input
                          value={line.amount}
                          onChange={(event) => setLine(line.employeeId, { amount: event.target.value.replace(/[^\d\s.,]/g, ""), on: true })}
                          inputMode="decimal"
                          aria-label={`Сумма — ${line.fullName}`}
                          placeholder="0"
                          className="min-w-0 flex-1 bg-transparent text-right text-sm font-semibold tabular-nums outline-none placeholder:text-slate-300"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Откуда" hint={payHint(option, true, unit)}>
                  <PaySelect options={form.options} value={pay} onChange={(value: PayRef) => setPay(value)} outgoing label="Откуда" />
                </Field>
                <Field label="Дата">
                  <Input type="date" value={opDate} max={form.today} onChange={(event) => setOpDate(event.target.value)} aria-label="Дата" />
                </Field>
              </div>
              {leftOut.length > 0 ? (
                <div className="flex gap-2 rounded-lg bg-blue-50 px-3 py-2 text-blue-900">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  <p>
                    Не отмечены: {leftOut.map((line) => `${line.fullName} — ${money(line.due)}`).join(", ")}. Это останется долгом и перейдёт в {monthLower(nextMonth(form.salaryMonth), form.today)}, если закрыть месяц.
                  </p>
                </div>
              ) : null}
            </>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {chosen.length} {chosen.length === 1 ? "человек" : chosen.length >= 2 && chosen.length <= 4 ? "человека" : "человек"}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button onClick={submit} disabled={busy || !form || chosen.length === 0} className="bg-red-600 hover:bg-red-700">
              {busy ? <Loader2 className="animate-spin" /> : null}
              Выплатить {total > 0 ? `${money(total)} ${unit}` : ""}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** «Закрыть ноябрь?»: the month's figures freeze, what is left unpaid carries over. */
export function CloseMonthDialog({
  month,
  rows,
  unit,
  today,
  onClose,
  onDone,
}: {
  month: MonthKey;
  rows: EmployeeMonth[];
  unit: string;
  today: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const totals = useMemo(() => {
    const sumOf = (pick: (row: EmployeeMonth) => number) => Math.round(rows.reduce((acc, row) => acc + pick(row), 0) * 100) / 100;
    return { accrued: sumOf((row) => row.accrued), carry: sumOf((row) => row.carry), paid: sumOf((row) => row.paid), due: sumOf((row) => row.due) };
  }, [rows]);
  const owing = rows.filter((row) => row.due > 0.005);
  const name = monthLower(month, today);
  const next = monthLower(nextMonth(month), today);

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await closePayrollMonth(month);
      if (!result.ok) return setError(result.error);
      onDone(
        result.data.debt > 0
          ? `${name.charAt(0).toUpperCase() + name.slice(1)} закрыт. Долг ${money(result.data.debt)} ${unit} перешёл в ${next}.`
          : `${name.charAt(0).toUpperCase() + name.slice(1)} закрыт. Долгов нет.`,
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className="flex size-8 items-center justify-center rounded-lg bg-blue-50 text-primary">
              <Lock className="size-4" />
            </span>
            Закрыть {name}?
          </DialogTitle>
          <DialogDescription>Суммы за {name} больше не изменятся</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm">
          <div className="rounded-lg border bg-slate-50 px-4 py-2">
            <div className="flex justify-between py-1">
              <span className="text-muted-foreground">Начислено за {name}</span>
              <b className="tabular-nums">{money(totals.accrued)}</b>
            </div>
            {Math.abs(totals.carry) >= 0.005 ? (
              <div className="flex justify-between py-1">
                <span className="text-muted-foreground">С прошлых месяцев</span>
                <b className="tabular-nums">
                  {totals.carry > 0 ? "+" : "−"}
                  {money(Math.abs(totals.carry))}
                </b>
              </div>
            ) : null}
            <div className="flex justify-between py-1">
              <span className="text-muted-foreground">Выплачено</span>
              <b className="tabular-nums text-red-600">−{money(totals.paid)}</b>
            </div>
            <div className="mt-1 flex justify-between border-t py-1.5 font-semibold">
              <span>{totals.due > 0 ? `Остаётся долгом, перейдёт в ${next}` : "Остаток"}</span>
              <b className="tabular-nums">{money(totals.due)}</b>
            </div>
          </div>
          {owing.length > 0 ? (
            <div className="rounded-lg border px-3">
              {owing.map((row) => (
                <div key={row.employeeId} className="flex justify-between border-b border-dashed py-2 last:border-0">
                  <span>{row.fullName}</span>
                  <b className="tabular-nums">{money(row.due)}</b>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
            <Info className="mt-0.5 size-4 shrink-0" />
            <p>
              После закрытия табель, премии, штрафы и схемы за {name} не правятся. Ошибку исправляют строкой «Поправка за {name}» в следующем месяце.
              Выплатить долг можно в любой момент.
            </p>
          </div>
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Назад
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Lock />}
            Закрыть {name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
