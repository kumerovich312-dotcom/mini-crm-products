"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, Clock, Loader2, Lock, MessageCircle, Printer, RotateCcw, Search, Undo2, Unlock, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { PosShift } from "@/modules/pos/types";

import { tillApi } from "./api";
import { dayKey, fmt, methodName, money2, parseSum, plural, qty, timeText } from "./logic";
import { Receipt } from "./receipt";
import type { TillReturn, TillSale } from "./store";
import type { Till } from "./till-app";

/** Made in the open shift (or today, where the point works without shifts). */
function inShift(till: Till, at: string): boolean {
  const open = till.data.shift.open;
  return open ? at >= open.openedAt : dayKey(at) === dayKey(new Date().toISOString());
}

/** Receipts of the open shift (or of today, where the point works without shifts). */
function shiftSales(till: Till): TillSale[] {
  return till.sales.filter((entry) => inShift(till, entry.sale.soldAt));
}

function shiftReturns(till: Till): TillReturn[] {
  return till.returns.filter((entry) => inShift(till, entry.returnedAt));
}

type ListRow = { kind: "sale"; at: string; entry: TillSale } | { kind: "return"; at: string; entry: TillReturn };

function returnMoneyText(entry: TillReturn, till: Till) {
  if (entry.refunded <= 0) return "уменьшили долг";
  const method = entry.methodId ? methodName(till.data.methods, entry.methodId) : "";
  return entry.amount > entry.refunded + 0.004 ? `${method} + уменьшили долг` : method;
}

function paymentText(record: TillSale, till: Till) {
  const paid = record.sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
  const parts = record.sale.payments.map((payment) => methodName(till.data.methods, payment.methodId));
  if (paid < record.total - 0.004) parts.push("в долг");
  return parts.join(" + ") || "в долг";
}

export function ShiftScreen({
  till,
  onClose,
  onReturn,
  onShiftAction,
  onWhatsapp,
}: {
  till: Till;
  onClose: () => void;
  onReturn: (number: string) => void;
  onShiftAction: (action: "open" | "close") => void;
  onWhatsapp: (record: TillSale) => void;
}) {
  const { data, net } = till;
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<TillSale | null>(null);
  const list = useMemo(() => shiftSales(till), [till]);
  const returns = useMemo(() => shiftReturns(till), [till]);
  const shown = useMemo(() => {
    const rows: ListRow[] = [
      ...list.map((entry): ListRow => ({ kind: "sale", at: entry.sale.soldAt, entry })),
      ...returns.map((entry): ListRow => ({ kind: "return", at: entry.returnedAt, entry })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const text = query.trim().toLowerCase();
    if (!text) return rows;
    return rows.filter((row) =>
      (row.kind === "sale" ? `${row.entry.serverNumber ?? row.entry.numberText} ${row.entry.customerName}` : `возврат ${row.entry.receiptNumber} ${row.entry.customerName}`)
        .toLowerCase()
        .includes(text),
    );
  }, [list, returns, query]);
  const pending = till.sales.filter((entry) => entry.state === "pending").length + till.returns.filter((entry) => entry.state === "pending").length;
  const refunds = money2(returns.reduce((sum, entry) => sum + entry.refunded, 0));

  const summary = useMemo(() => {
    const byMethod = new Map<string, number>();
    let revenue = 0;
    let debt = 0;
    for (const entry of list) {
      revenue += entry.total;
      let paid = 0;
      for (const payment of entry.sale.payments) {
        byMethod.set(payment.methodId, (byMethod.get(payment.methodId) ?? 0) + payment.amount);
        paid += payment.amount;
      }
      debt += Math.max(0, entry.total - paid);
    }
    return { revenue: money2(revenue), debt: money2(debt), byMethod };
  }, [list]);

  const open = data.shift.open;
  return (
    <div className="grid flex-1 gap-3 p-3 sm:gap-4 sm:p-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 overflow-hidden rounded-2xl border bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-3 sm:px-4">
          <Button variant="ghost" size="sm" className="max-sm:-ml-2" onClick={onClose}>
            <ArrowLeft />
            К продаже
          </Button>
          <b>{open ? "Чеки смены" : "Чеки за сегодня"}</b>
          <span className="text-sm text-muted-foreground">
            {list.length} {plural(list.length, "чек", "чека", "чеков")} этой кассы{returns.length > 0 ? `, возвратов: ${returns.length}` : ""}
          </span>
          <span className="flex-1" />
          <div className="flex h-10 w-full items-center gap-2 rounded-lg border px-3 sm:h-9 sm:w-64">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Номер чека или клиент" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {/* A phone shows the time, the number (the buyer under it), the sum and the state; the rest joins as the pane widens. */}
                <th className="px-3 py-2.5 sm:px-4">Время</th>
                <th className="px-2 py-2.5">Чек</th>
                <th className="hidden px-2 py-2.5 md:table-cell">Покупатель</th>
                <th className="hidden px-2 py-2.5 text-right xl:table-cell">Товаров</th>
                <th className="px-2 py-2.5 text-right">Сумма</th>
                <th className="hidden px-2 py-2.5 sm:table-cell">Оплата</th>
                <th className="px-3 py-2.5 sm:px-4">В системе</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-muted-foreground">
                    Чеков пока нет.
                  </td>
                </tr>
              ) : (
                shown.map((row) =>
                  row.kind === "sale" ? (
                    <tr
                      key={row.entry.id}
                      onClick={() => setOpened(row.entry)}
                      className={cn("cursor-pointer border-b last:border-b-0 hover:bg-slate-50", row.entry.state !== "sent" && "bg-amber-50/40")}
                    >
                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums sm:px-4">{timeText(row.entry.sale.soldAt)}</td>
                      <td className="px-2 py-2.5">
                        <span className="font-mono text-xs font-semibold text-primary">{row.entry.serverNumber ?? row.entry.numberText}</span>
                        <small className="block max-w-[140px] truncate text-xs text-muted-foreground md:hidden">{row.entry.customerName}</small>
                      </td>
                      <td className="hidden px-2 py-2.5 md:table-cell">{row.entry.customerName}</td>
                      <td className="hidden px-2 py-2.5 text-right tabular-nums xl:table-cell">{qty(row.entry.sale.items.reduce((sum, item) => sum + item.quantity, 0))}</td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right font-semibold tabular-nums">{fmt(row.entry.total)}</td>
                      <td className="hidden px-2 py-2.5 text-muted-foreground sm:table-cell">{paymentText(row.entry, till)}</td>
                      <td className="px-3 py-2.5 sm:px-4">
                        <StateBadge state={row.entry.state} error={row.entry.error} />
                      </td>
                    </tr>
                  ) : (
                    <tr key={row.entry.id} className={cn("border-b last:border-b-0", row.entry.state !== "sent" ? "bg-amber-50/40" : "bg-slate-50/60")}>
                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums sm:px-4">{timeText(row.entry.returnedAt)}</td>
                      <td className="px-2 py-2.5">
                        <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          <Undo2 className="size-3" />
                          возврат
                        </span>{" "}
                        <span className="font-mono text-xs font-semibold text-muted-foreground">{row.entry.receiptNumber}</span>
                        <small className="block max-w-[140px] truncate text-xs text-muted-foreground md:hidden">{row.entry.customerName}</small>
                        {/* A return row does not open: what its hidden columns say goes here. */}
                        <small className="block text-xs text-muted-foreground xl:hidden">
                          {qty(row.entry.lines.reduce((sum, line) => sum + line.quantity, 0))} шт
                          <span className="sm:hidden"> · {returnMoneyText(row.entry, till)}</span>
                        </small>
                      </td>
                      <td className="hidden px-2 py-2.5 md:table-cell">{row.entry.customerName}</td>
                      <td className="hidden px-2 py-2.5 text-right tabular-nums xl:table-cell">−{qty(row.entry.lines.reduce((sum, line) => sum + line.quantity, 0))}</td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right font-semibold tabular-nums text-amber-800">−{fmt(row.entry.amount)}</td>
                      <td className="hidden px-2 py-2.5 text-muted-foreground sm:table-cell">{returnMoneyText(row.entry, till)}</td>
                      <td className="px-3 py-2.5 sm:px-4">
                        <StateBadge state={row.entry.state} error={row.entry.error} />
                        {row.entry.state === "error" ? (
                          <>
                            <p className="mt-1 max-w-[240px] text-xs text-red-600">{row.entry.error}</p>
                            {row.entry.refunded > 0 ? (
                              <p className="mt-1 max-w-[240px] text-xs text-muted-foreground">
                                Деньги покупателю отданы, а в системе возврата нет — сообщите руководителю.
                              </p>
                            ) : null}
                            <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline" onClick={() => void till.retryReturn(row.entry.id)}>
                              <RotateCcw className="size-3" />
                              Отправить снова
                            </button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ),
                )
              )}
            </tbody>
          </table>
        </div>
        <p className="border-t bg-slate-50 px-3 py-2 text-xs text-muted-foreground sm:px-4">
          Клик по чеку — повторить печать, отправить в WhatsApp или сделать возврат (можно и без интернета).
        </p>
      </div>

      <div className="space-y-3">
        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <h3 className="mb-2 font-semibold">{open ? `Смена ${open.openedByName}` : data.shift.required ? "Смена закрыта" : "Сегодня"}</h3>
          <dl className="divide-y text-sm">
            {open ? <Row label="Открыта" value={`${dayKey(open.openedAt) === dayKey(new Date().toISOString()) ? "сегодня" : dayKey(open.openedAt)} ${timeText(open.openedAt)}`} /> : null}
            <Row label="Чеков (эта касса)" value={String(list.length)} />
            <Row label="Выручка" value={fmt(summary.revenue)} />
            {[...summary.byMethod.entries()].map(([id, amount]) => (
              <Row key={id} label={methodName(data.methods, id)} value={fmt(amount)} />
            ))}
            {summary.debt > 0 ? <Row label="В долг" value={fmt(summary.debt)} /> : null}
            {returns.length > 0 ? <Row label={`Возвраты (${returns.length}) деньгами`} value={refunds > 0 ? `−${fmt(refunds)}` : "0"} /> : null}
            {open ? <Row label="На начало смены" value={fmt(open.openingCounted)} /> : null}
            <Row label="Наличные по учёту" value={fmt(data.shift.cash)} strong />
          </dl>
          <p className="mt-2 text-xs text-muted-foreground">
            «Наличные по учёту» — по данным системы на {net.lastSyncAt ? timeText(net.lastSyncAt) : "последний обмен"}, со всеми кассами точки.
          </p>
        </div>
        {data.shift.required || open ? (
          open ? (
            <>
              <Button variant="outline" className="w-full" disabled={!net.online || pending > 0} onClick={() => onShiftAction("close")}>
                <Lock />
                Закрыть смену
              </Button>
              {!net.online || pending > 0 ? (
                <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <WifiOff className="mt-0.5 size-3.5 shrink-0" />
                  Закрыть смену можно, когда все чеки и возвраты уйдут в систему{pending > 0 ? `: сейчас ждут связи ${pending}` : " — нужен интернет"}. Иначе итоги кассы не сойдутся.
                </p>
              ) : null}
            </>
          ) : (
            <Button className="w-full" disabled={!net.online} onClick={() => onShiftAction("open")}>
              <Unlock />
              Открыть смену
            </Button>
          )
        ) : null}
      </div>

      {opened ? (
        <ReceiptDialog
          record={till.sales.find((entry) => entry.id === opened.id) ?? opened}
          till={till}
          onClose={() => setOpened(null)}
          onReturn={(number) => {
            setOpened(null);
            onReturn(number);
          }}
          onWhatsapp={onWhatsapp}
        />
      ) : null}
    </div>
  );
}

function StateBadge({ state, error }: { state: "pending" | "sent" | "error"; error: string | null }) {
  if (state === "sent") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
        <Check className="size-3.5" />
        отправлен
      </span>
    );
  }
  if (state === "pending") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
        <Clock className="size-3.5" />
        ждёт связи
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600" title={error ?? undefined}>
      <AlertTriangle className="size-3.5" />
      не принят
    </span>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("tabular-nums", strong ? "font-bold" : "font-medium")}>{value}</dd>
    </div>
  );
}

function ReceiptDialog({
  record,
  till,
  onClose,
  onReturn,
  onWhatsapp,
}: {
  record: TillSale;
  till: Till;
  onClose: () => void;
  onReturn: (number: string) => void;
  onWhatsapp: (record: TillSale) => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-[460px]">
        <div className="space-y-3 p-4 sm:p-5">
          <DialogTitle className="text-lg font-semibold">Чек {record.serverNumber ?? record.numberText}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {record.state === "sent" ? "В системе." : record.state === "pending" ? "Ещё на этом компьютере — уйдёт, когда будет связь." : `Система не приняла чек: ${record.error}`}
          </DialogDescription>
          <div className="max-h-[50vh] overflow-y-auto rounded-lg border bg-white p-4">
            <Receipt record={record} data={till.data} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => till.print(record)}>
              <Printer />
              Печать
            </Button>
            <Button variant="outline" disabled={!record.customerPhone} onClick={() => onWhatsapp(record)}>
              <MessageCircle />
              WhatsApp
            </Button>
            {record.state === "error" ? (
              <Button variant="outline" onClick={() => void till.retrySale(record.id)}>
                <RotateCcw />
                Отправить снова
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button
              variant="outline"
              disabled={record.state === "error" || !till.cashier.rights.return}
              title={record.state === "error" ? "Сначала отправьте чек снова" : !till.cashier.rights.return ? "Возвраты вам не разрешены" : undefined}
              onClick={() => onReturn(record.numberText)}
            >
              <Undo2 />
              Возврат
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Open or close the shift of the point's desk: the cash is counted, a difference is written as surplus or shortage. */
export function ShiftDialog({ till, action, onClose }: { till: Till; action: "open" | "close"; onClose: () => void }) {
  const [counted, setCounted] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ difference: number } | null>(null);
  const unit = till.data.company.unit;
  const expected = till.data.shift.cash;
  const value = parseSum(counted);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!Number.isFinite(value)) return setError("Сколько денег в ящике: укажите сумму, можно 0.");
    setBusy(true);
    setError(null);
    try {
      const answer = await tillApi<{ difference: number; shift: PosShift }>("shift", {
        token: till.token,
        body: { action, sellerId: till.cashier.userId, counted: value, comment },
      });
      await till.setShift(answer.shift);
      setResult({ difference: answer.difference });
      void till.sync();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-[440px]">
        {result ? (
          <div className="space-y-4 p-4 sm:p-6">
            <DialogTitle className="text-lg font-semibold">{action === "open" ? "Смена открыта" : "Смена закрыта"}</DialogTitle>
            <DialogDescription className="text-sm">
              {result.difference === 0
                ? "Деньги сошлись с учётом."
                : result.difference > 0
                  ? `Излишек ${fmt(result.difference)} ${unit} — записан в «Деньгах».`
                  : `Недостача ${fmt(-result.difference)} ${unit} — записана в «Деньгах».`}
            </DialogDescription>
            <Button className="w-full" autoFocus onClick={onClose}>
              Готово
            </Button>
          </div>
        ) : (
          <form className="space-y-4 p-4 sm:p-6" onSubmit={(event) => void submit(event)}>
            <DialogTitle className="text-lg font-semibold">{action === "open" ? "Открыть смену" : "Закрыть смену"}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Пересчитайте деньги в ящике кассы точки «{till.data.register.pointName}». По учёту там {fmt(expected)} {unit}.
            </DialogDescription>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Сколько денег в ящике</span>
              <Input autoFocus value={counted} onChange={(event) => setCounted(event.target.value.replace(/[^\d\s.,]/g, ""))} inputMode="decimal" placeholder={fmt(expected)} className="h-12 text-lg" />
            </label>
            {Number.isFinite(value) && money2(value - expected) !== 0 ? (
              <p className={cn("rounded-lg px-3 py-2 text-sm", value > expected ? "bg-blue-50 text-blue-800" : "bg-amber-50 text-amber-900")}>
                {value > expected ? `Излишек ${fmt(value - expected)}` : `Недостача ${fmt(expected - value)}`} {unit} — запишется в «Деньгах».
              </p>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Комментарий</span>
              <Input value={comment} onChange={(event) => setComment(event.target.value)} maxLength={300} placeholder="Необязательно" />
            </label>
            {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Отмена
              </Button>
              <Button type="submit" className="flex-1" disabled={busy || !counted.trim()}>
                {busy ? <Loader2 className="animate-spin" /> : action === "open" ? <Unlock /> : <Lock />}
                {action === "open" ? "Открыть смену" : "Закрыть смену"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
