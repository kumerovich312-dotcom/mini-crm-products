"use client";

import { Fragment, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Gift, Loader2, Minus, Pencil, Plus, Printer, Undo2, Wallet, X } from "lucide-react";

import { Field, Notice } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { PayDialog } from "@/components/payroll/pay-dialog";
import { MonthTabs, amountText, dateDot, dayDot, money, schemeLines, signedMoney } from "@/components/payroll/payroll-parts";
import { SchemeDialog } from "@/components/payroll/scheme-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { operationNumber } from "@/modules/money/types";
import { addPayrollLine, deletePayrollLine, loadSalaryTab } from "@/modules/payroll/payroll.actions";
import {
  PAYMENT_LABELS,
  monthIn,
  monthLower,
  monthName,
  monthSince,
  type EmployeePayrollData,
  type LineInput,
  type SchemeFormData,
  type ShortageRow,
} from "@/modules/payroll/types";

type LineKind = LineInput["kind"];

const typed = (value: string) => {
  const text = value.replace(/[\s  ]/g, "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : 0;
};

/** Премия, штраф или удержание, сдельно, поправка за закрытый месяц. */
function LineDialog({
  data,
  kind,
  shortage,
  onClose,
  onDone,
}: {
  data: EmployeePayrollData;
  kind: LineKind;
  shortage: ShortageRow | null;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const pieces = data.scheme?.pieces ?? [];
  const [amount, setAmount] = useState(shortage ? amountText(shortage.amount) : "");
  const [comment, setComment] = useState("");
  const [piece, setPiece] = useState(pieces[0]?.name ?? "");
  const [pieceName, setPieceName] = useState("");
  const [rate, setRate] = useState("");
  const [quantity, setQuantity] = useState("");
  const [negative, setNegative] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const unit = data.unit;
  const other = piece === "";
  const pieceRate = other ? typed(rate) : (pieces.find((item) => item.name === piece)?.rate ?? 0);
  const pieceSum = Math.round(pieceRate * typed(quantity) * 100) / 100;
  const target = kind === "correction" ? data.firstOpenMonth : data.month;

  const title =
    kind === "bonus"
      ? "Премия"
      : kind === "fine"
        ? shortage
          ? `Удержать недостачу ${dayDot(shortage.day)}`
          : "Штраф или удержание"
        : kind === "piece"
          ? "Сдельная работа"
          : `Поправка за ${monthLower(data.month, data.today)}`;

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await addPayrollLine({
        employeeId: data.employee.id,
        month: data.month,
        kind,
        amount,
        comment,
        negative,
        pieceName: other ? pieceName : piece,
        rate: other ? rate : undefined,
        quantity,
        shiftId: shortage?.shiftId ?? null,
        forMonth: kind === "correction" ? data.month : null,
      });
      if (!result.ok) return setError(result.error);
      onDone(
        kind === "correction"
          ? `Поправка за ${monthLower(data.month, data.today)} внесена в ${monthLower(target, data.today)}.`
          : shortage
            ? `Недостача ${dayDot(shortage.day)} удержана в расчёте за ${monthLower(data.month, data.today)}.`
            : `${title}: внесено в расчёт за ${monthLower(data.month, data.today)}.`,
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span
              className={cn(
                "flex size-8 items-center justify-center rounded-lg",
                kind === "fine" ? "bg-red-50 text-red-600" : kind === "bonus" ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-primary",
              )}
            >
              {kind === "bonus" ? <Gift className="size-4" /> : kind === "fine" ? <Minus className="size-4" /> : kind === "piece" ? <Plus className="size-4" /> : <Pencil className="size-4" />}
            </span>
            {title}
          </DialogTitle>
          <DialogDescription>
            {data.employee.fullName} ·{" "}
            {kind === "correction"
              ? `${monthName(data.month, data.today).toLowerCase()} закрыт — строка пойдёт в ${monthLower(target, data.today)}`
              : `${monthName(data.month, data.today).toLowerCase()}`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm">
          {shortage ? (
            <p className="rounded-md bg-slate-50 px-3 py-2 text-muted-foreground">
              Смена {dateDot(shortage.day)}
              {shortage.pointName ? ` · ${shortage.pointName}` : ""}: недостача {money(shortage.amount)} {unit}, операция № {operationNumber(shortage.operationNumber)}.
              Удержать можно всё или часть.
            </p>
          ) : null}
          {kind === "correction" ? (
            <div className="inline-flex rounded-lg border bg-slate-50 p-1">
              {(
                [
                  [false, "Доплатить"],
                  [true, "Удержать"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setNegative(value)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm transition-colors",
                    negative === value ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {kind === "piece" ? (
            <>
              <Field label="Работа">
                <select className={selectClassName} value={piece} onChange={(event) => setPiece(event.target.value)} aria-label="Работа">
                  {pieces.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name} — {money(item.rate)} {unit}
                    </option>
                  ))}
                  <option value="">Другая работа…</option>
                </select>
              </Field>
              {other ? (
                <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
                  <Field label="Название">
                    <Input value={pieceName} maxLength={80} onChange={(event) => setPieceName(event.target.value)} aria-label="Название работы" placeholder="Например: сборка стеллажа" />
                  </Field>
                  <Field label="Ставка">
                    <Input value={rate} inputMode="decimal" onChange={(event) => setRate(event.target.value.replace(/[^\d\s.,]/g, ""))} aria-label="Ставка" />
                  </Field>
                </div>
              ) : null}
              <Field label="Количество" hint={pieceSum > 0 ? `Сумма: ${money(pieceRate)} × ${quantity} = ${money(pieceSum)} ${unit}` : undefined}>
                <Input value={quantity} inputMode="decimal" autoFocus onChange={(event) => setQuantity(event.target.value.replace(/[^\d.,]/g, ""))} aria-label="Количество" placeholder="Например: 18" />
              </Field>
            </>
          ) : (
            <Field label="Сумма">
              <div className="flex h-11 items-center rounded-md border border-input bg-white px-3 shadow-sm focus-within:ring-2 focus-within:ring-ring">
                <input
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^\d\s.,]/g, ""))}
                  inputMode="decimal"
                  autoFocus
                  aria-label="Сумма"
                  placeholder="0"
                  className="min-w-0 flex-1 bg-transparent text-lg font-semibold tabular-nums outline-none placeholder:text-slate-300"
                />
                <span className="pl-2 text-sm text-muted-foreground">{unit}</span>
              </div>
            </Field>
          )}
          <Field label={kind === "bonus" ? "За что (необязательно)" : kind === "piece" ? "Комментарий (необязательно)" : kind === "fine" && shortage ? "Комментарий (необязательно)" : "За что"}>
            <Input
              value={comment}
              maxLength={300}
              onChange={(event) => setComment(event.target.value)}
              aria-label="За что"
              placeholder={
                kind === "bonus"
                  ? "Например: выполнен план продаж"
                  : kind === "fine"
                    ? shortage
                      ? "Например: сдача покупателю"
                      : "Например: опоздание"
                    : kind === "piece"
                      ? "Например: машина от поставщика"
                      : "Например: не учли 2 выхода"
              }
            />
          </Field>
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />}
            Внести
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function EmployeePayroll({ data }: { data: EmployeePayrollData }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<{ type: "line"; kind: LineKind; shortage: ShortageRow | null } | { type: "pay" } | null>(null);
  const [schemeForm, setSchemeForm] = useState<SchemeFormData | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [removing, startRemove] = useTransition();
  const [loadingScheme, startScheme] = useTransition();
  const row = data.row;
  const name = monthLower(data.month, data.today);
  const editable = data.status !== "closed" && data.rights.manage;
  const removable = editable && data.row.lines.some((line) => line.lineId);
  const unit = data.unit;

  const done = (text: string) => {
    setDialog(null);
    setSchemeForm(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  };

  function removeLine(id: string) {
    startRemove(async () => {
      const result = await deletePayrollLine(id);
      setNotice(result.ok ? { tone: "ok", text: "Строка удалена." } : { tone: "error", text: result.error });
      if (result.ok) router.refresh();
    });
  }

  function editScheme() {
    startScheme(async () => {
      const result = await loadSalaryTab(data.employee.id);
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      setSchemeForm(result.data.form);
    });
  }

  const subtitle = [data.employee.position, data.employee.pointName, monthName(data.month)].filter(Boolean).join(" · ");
  const canPay = data.rights.pay && row.due > 0;
  const history = data.history.filter((item) => item.month !== data.month).slice(0, 6);

  return (
    <div className="space-y-4">
      <PageHeader
        title={data.employee.fullName}
        back={{ href: `/dashboard/payroll?month=${data.month}`, label: `Зарплата · ${name}` }}
        badge={<span className="text-sm text-muted-foreground">{subtitle}</span>}
        action={
          <>
            <Button variant="outline" asChild>
              <Link href={`/print/payroll/${data.employee.id}?month=${data.month}`} target="_blank">
                <Printer />
                {/* Beside «Выплатить 34 433» the full name does not fit one row of a phone. */}
                {canPay ? <span className="sm:hidden">Листок</span> : null}
                <span className={cn(canPay && "max-sm:hidden")}>Расчётный листок</span>
              </Link>
            </Button>
            {canPay ? (
              <Button onClick={() => setDialog({ type: "pay" })}>
                <Wallet />
                Выплатить {money(row.due)}
              </Button>
            ) : null}
          </>
        }
      />

      <MonthTabs tabs={data.tabs} month={data.month} today={data.today} onOpen={(month) => router.push(`/dashboard/payroll/${data.employee.id}?month=${month}`)} />

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <Card className="overflow-hidden">
          <div className="bg-slate-50 px-4 py-2 text-[11.5px] font-bold uppercase tracking-wide text-muted-foreground">Начислено</div>
          {row.lines.length === 0 ? (
            <p className="border-t px-4 py-3 text-sm text-muted-foreground">
              {row.hasScheme ? `В ${name} ничего не начислено.` : "Схемы оплаты нет — задайте её справа, в «Как платим»."}
            </p>
          ) : null}
          {row.lines.map((line) => (
            <div key={line.key} className="group grid grid-cols-[1fr_auto] items-center gap-3 border-t px-4 py-2.5 text-[13.5px]">
              <div className="min-w-0">
                <b className="font-semibold">{line.title}</b>
                {line.detail || line.source ? (
                  <small className="block text-xs text-muted-foreground">
                    {line.detail}
                    {line.source ? (
                      <span
                        className={cn(
                          "ml-1.5 inline-flex rounded px-1.5 py-px text-[11px] font-semibold",
                          line.source === "shifts"
                            ? "bg-emerald-50 text-emerald-700"
                            : line.source === "sales"
                              ? "bg-sky-50 text-sky-700"
                              : "bg-slate-100 text-slate-600",
                        )}
                      >
                        {line.source === "shifts" ? "из смен" : line.source === "sales" ? "из продаж" : "из кассы"}
                      </span>
                    ) : null}
                  </small>
                ) : null}
                {line.breakdown?.length ? (
                  <div className="mt-1.5 grid max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-0.5 text-xs text-muted-foreground">
                    {line.breakdown.map((item) => (
                      <Fragment key={item.label}>
                        <span>{item.label}</span>
                        <span className="text-right tabular-nums">{item.amount < 0 ? `−${money(-item.amount)}` : money(item.amount)}</span>
                      </Fragment>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "whitespace-nowrap font-semibold tabular-nums",
                    line.amount < 0 ? "text-red-600" : ["bonus", "piece", "correction"].includes(line.kind) ? "text-emerald-700" : "",
                  )}
                >
                  {["bonus", "fine", "piece", "correction"].includes(line.kind) ? signedMoney(line.amount) : money(line.amount)}
                </span>
                {editable && line.lineId ? (
                  <button
                    type="button"
                    onClick={() => removeLine(line.lineId!)}
                    disabled={removing}
                    aria-label={`Удалить: ${line.title}`}
                    // A touch screen has no hover: there the cross is always in sight and finger-sized.
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 focus:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:p-2.5"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : removable ? (
                  <span className="w-[22px] [@media(hover:none)]:w-[34px]" aria-hidden />
                ) : null}
              </div>
            </div>
          ))}
          <div className="flex justify-between border-t bg-slate-50 px-4 py-2.5 text-[14.5px] font-bold">
            <span>Итого начислено</span>
            <span className="tabular-nums">{money(row.accrued)}</span>
          </div>
          {Math.abs(row.carry) >= 0.005 ? (
            <div className="flex justify-between border-t px-4 py-2.5 text-[13.5px]">
              <span>
                <b className="font-semibold">{row.carry > 0 ? "Долг прошлых месяцев" : "Переплата прошлых месяцев"}</b>
                <small className="block text-xs text-muted-foreground">
                  {row.carry > 0 && row.carryFrom ? `не доплатили ${monthSince(row.carryFrom)}` : "переходит из прошлых месяцев"}
                </small>
              </span>
              <span className="font-semibold tabular-nums">{signedMoney(row.carry)}</span>
            </div>
          ) : null}
          <div className="bg-slate-50 px-4 py-2 text-[11.5px] font-bold uppercase tracking-wide text-muted-foreground">Выплачено</div>
          {row.payments.length === 0 ? <p className="border-t px-4 py-2.5 text-sm text-muted-foreground">Пока ничего.</p> : null}
          {row.payments.map((payment) => (
            <div key={payment.id} className={cn("grid grid-cols-[1fr_auto] items-center gap-3 border-t px-4 py-2.5 text-[13.5px]", payment.cancelled && "opacity-60")}>
              <div>
                <b className={cn("font-semibold", payment.cancelled && "line-through")}>
                  {PAYMENT_LABELS[payment.kind]} {dayDot(payment.opDate)}
                </b>
                <small className="block text-xs text-muted-foreground">
                  {payment.where} · операция № {operationNumber(payment.operationNumber)}
                  {payment.cancelled ? " · отменена, не считается" : ""}
                </small>
              </div>
              <span className={cn("font-semibold tabular-nums", !payment.cancelled && "text-red-600")}>−{money(payment.amount)}</span>
            </div>
          ))}
          <div className="flex justify-between border-t bg-blue-50 px-4 py-3 text-base font-bold text-blue-900">
            <span>{row.due < 0 ? "Переплата" : "К выплате"}</span>
            <span className="tabular-nums">{money(Math.abs(row.due))}</span>
          </div>
          {editable ? (
            <div className="flex flex-wrap gap-2 border-t px-4 py-3">
              {/* On a phone the three share one row: «Штраф или удержание» is «Штраф» there, the window it opens has the full name. */}
              <Button size="sm" variant="outline" className="max-sm:flex-1 max-sm:px-2" onClick={() => setDialog({ type: "line", kind: "bonus", shortage: null })}>
                <Gift />
                Премия
              </Button>
              <Button size="sm" variant="outline" className="max-sm:flex-1 max-sm:px-2" onClick={() => setDialog({ type: "line", kind: "fine", shortage: null })}>
                <Minus />
                <span>
                  Штраф<span className="max-sm:hidden"> или удержание</span>
                </span>
              </Button>
              <Button size="sm" variant="outline" className="max-sm:flex-1 max-sm:px-2" onClick={() => setDialog({ type: "line", kind: "piece", shortage: null })}>
                <Plus />
                Сдельно
              </Button>
            </div>
          ) : data.status === "closed" && data.rights.manage ? (
            <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
              <Button size="sm" variant="outline" onClick={() => setDialog({ type: "line", kind: "correction", shortage: null })}>
                <Undo2 />
                Поправка за {name}
              </Button>
              месяц закрыт — поправка пойдёт в {monthLower(data.firstOpenMonth, data.today)}
            </div>
          ) : null}
        </Card>

        <div className="space-y-4">
          <Card className="p-4">
            <div className="mb-2 flex items-center">
              <h3 className="text-sm font-semibold">Как платим</h3>
              {data.rights.manage ? (
                <button type="button" onClick={editScheme} disabled={loadingScheme} className="ml-auto text-xs font-semibold text-primary hover:underline">
                  {loadingScheme ? "…" : data.scheme ? "Изменить" : "Задать"}
                </button>
              ) : null}
            </div>
            {data.scheme ? (
              <>
                {schemeLines(data.scheme, unit).map((line) => (
                  <div key={`${line.label}-${line.value}`} className="flex justify-between gap-3 border-b border-dashed py-1.5 text-sm last:border-0">
                    <span className="text-muted-foreground">{line.label}</span>
                    <b className="text-right font-semibold">{line.value}</b>
                  </div>
                ))}
                <p className="mt-1.5 text-xs text-muted-foreground">
                  действует с 01.{data.scheme.validFrom.slice(5)}.{data.scheme.validFrom.slice(0, 4)}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Схемы нет.</p>
            )}
          </Card>
          {data.shortages.length > 0 ? (
            <Card className="p-4">
              <h3 className="mb-1 text-sm font-semibold">Недостачи кассы в смены сотрудника</h3>
              <p className="mb-2 text-xs text-muted-foreground">Удержать или нет — решает руководитель.</p>
              {data.shortages.map((item) => (
                <div key={item.shiftId} className="flex items-center gap-2 border-t border-dashed py-2 text-sm first:border-0">
                  <span>
                    {dayDot(item.day)}
                    {item.pointName ? <small className="block text-xs text-muted-foreground">{item.pointName}</small> : null}
                  </span>
                  <b className="ml-auto tabular-nums">{money(item.amount)}</b>
                  {item.deductedIn ? (
                    <span className="whitespace-nowrap rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">удержано {monthIn(item.deductedIn)}</span>
                  ) : editable ? (
                    <Button size="sm" variant="outline" onClick={() => setDialog({ type: "line", kind: "fine", shortage: item })}>
                      Удержать
                    </Button>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">не удержано</span>
                  )}
                </div>
              ))}
            </Card>
          ) : null}
          {history.length > 0 ? (
            <Card className="p-4">
              <h3 className="mb-1 text-sm font-semibold">Другие месяцы</h3>
              {history.map((item) => (
                <Link
                  key={item.month}
                  href={`/dashboard/payroll/${data.employee.id}?month=${item.month}`}
                  className="flex justify-between gap-3 border-b border-dashed py-1.5 text-sm last:border-0 hover:text-primary"
                >
                  <span className="text-muted-foreground">{monthName(item.month, data.today)}</span>
                  <b className="font-semibold tabular-nums">
                    {money(item.accrued)} · {Math.abs(item.rest) < 0.005 ? "выплачено" : item.rest > 0 ? `остаток ${money(item.rest)}` : `переплата ${money(-item.rest)}`}
                  </b>
                </Link>
              ))}
            </Card>
          ) : null}
        </div>
      </div>

      {dialog?.type === "line" ? (
        <LineDialog data={data} kind={dialog.kind} shortage={dialog.shortage} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.type === "pay" ? (
        <PayDialog month={data.month} employeeId={data.employee.id} initialKind={data.status === "current" ? "advance" : "salary"} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {schemeForm ? <SchemeDialog form={schemeForm} unit={unit} onClose={() => setSchemeForm(null)} onSaved={done} /> : null}
    </div>
  );
}
