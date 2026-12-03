"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Search, Undo2, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import type { PosReceipt } from "@/modules/pos/types";

import { tillApi } from "./api";
import { dateTimeText, fmt, money2, qty } from "./logic";
import { newId } from "./store";
import type { Till } from "./till-app";

type ReturnAnswer = { returnId: string; amount: number; refunded: number; number: string; duplicate: boolean };

/** Goods back by the receipt number: needs internet (the system checks what was paid and returned before). */
export function ReturnDialog({ till, initialNumber, onClose }: { till: Till; initialNumber: string; onClose: () => void }) {
  const { data } = till;
  const unit = data.company.unit;
  const cash = data.methods.find((method) => method.place === "cash");
  const [number, setNumber] = useState(initialNumber);
  const [receipt, setReceipt] = useState<PosReceipt | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [methodId, setMethodId] = useState(cash?.id ?? data.methods[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ReturnAnswer | null>(null);
  // One id for this return: pressing twice does not return twice.
  const [returnId] = useState(newId);

  const find = async (event?: React.FormEvent, text = number) => {
    event?.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await tillApi<{ receipt: PosReceipt }>(`receipt?number=${encodeURIComponent(text.trim())}`, { token: till.token });
      setReceipt(answer.receipt);
      setPicked({});
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Чек не найден.");
    } finally {
      setBusy(false);
    }
  };

  const items = receipt
    ? receipt.lines
        .map((line) => ({ line, quantity: Number((picked[line.orderItemId] ?? "").replace(",", ".")) }))
        .filter((entry) => Number.isFinite(entry.quantity) && entry.quantity > 0)
    : [];
  const tooMany = items.some((entry) => entry.quantity > entry.line.quantity - entry.line.returned + 1e-9);
  const estimate = money2(items.reduce((sum, entry) => sum + entry.quantity * entry.line.unitPaid, 0));
  const money = receipt ? money2(Math.min(estimate, Math.max(0, receipt.paidNet))) : 0;

  const submit = async () => {
    if (!receipt || items.length === 0 || tooMany) return;
    if (!reason.trim()) return setError("Напишите причину возврата.");
    setBusy(true);
    setError(null);
    try {
      const answer = await tillApi<ReturnAnswer>("return", {
        token: till.token,
        body: {
          id: returnId,
          orderId: receipt.orderId,
          sellerId: till.cashier.userId,
          items: items.map((entry) => ({ orderItemId: entry.line.orderItemId, quantity: entry.quantity })),
          methodId: money > 0 ? methodId : null,
          reason: reason.trim(),
        },
      });
      setDone(answer);
      void till.sync();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось оформить возврат.");
    } finally {
      setBusy(false);
    }
  };

  // The receipt number given from the shift screen: look it up at once.
  useEffect(() => {
    if (initialNumber && till.net.online) void find(undefined, initialNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the dialog opens
  }, []);

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-[620px]">
        {done ? (
          <div className="space-y-4 p-6">
            <span className="flex size-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 className="size-7" />
            </span>
            <DialogTitle className="text-xl font-semibold">Возврат по чеку {receipt?.number} оформлен</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">Товар снова на «{data.register.pointName}».</DialogDescription>
            <div className="rounded-xl border bg-slate-50 p-4 text-sm">
              {done.refunded > 0 ? (
                <p className="text-base">
                  Отдайте покупателю <b className="text-xl">{fmt(done.refunded)} {unit}</b>
                  {methodId === cash?.id ? " наличными" : ` (${data.methods.find((method) => method.id === methodId)?.name ?? ""})`}.
                </p>
              ) : (
                <p>Деньги не возвращаются: чек был не оплачен.</p>
              )}
              {done.amount > done.refunded + 0.004 ? <p className="mt-1 text-muted-foreground">{fmt(done.amount - done.refunded)} {unit} — уменьшили долг клиента.</p> : null}
            </div>
            <Button className="w-full" autoFocus onClick={onClose}>
              Готово
            </Button>
          </div>
        ) : (
          <div className="space-y-4 p-6">
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Undo2 className="size-5" />
              </span>
              <div>
                <DialogTitle className="text-lg font-semibold">Возврат товара</DialogTitle>
                <DialogDescription className="text-sm text-muted-foreground">По номеру чека: Т1-0015 или просто 15 для этой кассы.</DialogDescription>
              </div>
            </div>
            {!till.net.online ? (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <WifiOff className="mt-0.5 size-4 shrink-0" />
                Возврат — только с интернетом: система проверяет, что по чеку оплачено и что уже вернули.
              </p>
            ) : null}
            <form className="flex gap-2" onSubmit={(event) => void find(event)}>
              <Input value={number} onChange={(event) => setNumber(event.target.value)} placeholder="Номер чека" autoFocus={!initialNumber} className="h-11 font-mono" />
              <Button type="submit" variant="outline" className="h-11" disabled={busy || !number.trim() || !till.net.online}>
                {busy && !receipt ? <Loader2 className="animate-spin" /> : <Search />}
                Найти
              </Button>
            </form>

            {receipt ? (
              <>
                <div className="rounded-xl border">
                  <div className="flex items-center justify-between border-b bg-slate-50 px-4 py-2 text-sm">
                    <b>Чек {receipt.number}</b>
                    <span className="text-muted-foreground">
                      {dateTimeText(receipt.soldAt)} · {receipt.customerName} · {fmt(receipt.total)} {unit}
                    </span>
                  </div>
                  {receipt.lines.map((line) => {
                    const max = line.quantity - line.returned;
                    return (
                      <div key={line.orderItemId} className="flex items-center gap-3 border-b px-4 py-2.5 text-sm last:border-b-0">
                        <div className="min-w-0 flex-1">
                          <b className="block truncate font-medium">
                            {line.name}
                            {line.label ? `, ${line.label}` : ""}
                          </b>
                          <small className="text-xs text-muted-foreground">
                            куплено {qty(line.quantity)}
                            {line.returned > 0 ? `, уже вернули ${qty(line.returned)}` : ""} · {fmt(line.unitPaid)} {unit}/шт
                          </small>
                        </div>
                        {max > 0 ? (
                          <div className="flex items-center gap-2">
                            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setPicked((current) => ({ ...current, [line.orderItemId]: String(max) }))}>
                              все
                            </button>
                            <input
                              value={picked[line.orderItemId] ?? ""}
                              onChange={(event) => setPicked((current) => ({ ...current, [line.orderItemId]: event.target.value.replace(/[^\d.,]/g, "") }))}
                              inputMode="decimal"
                              placeholder="0"
                              aria-label={`Сколько вернуть: ${line.name}`}
                              className="h-9 w-16 rounded-lg border px-2 text-right tabular-nums outline-none focus:border-primary"
                            />
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">всё вернули</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                {tooMany ? <p className="text-sm text-red-600">Вернуть больше, чем купили, нельзя.</p> : null}
                {items.length > 0 && !tooMany ? (
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    На сумму ≈ <b>{fmt(estimate)} {unit}</b>
                    {money > 0 ? (
                      <>
                        , отдать деньгами — <b>{fmt(money)}</b>
                      </>
                    ) : (
                      " — уменьшит долг клиента"
                    )}
                  </p>
                ) : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  {money > 0 ? (
                    <label className="space-y-1.5">
                      <span className="text-sm font-medium">Как вернуть деньги</span>
                      <select value={methodId} onChange={(event) => setMethodId(event.target.value)} className={selectClassName}>
                        {data.methods.map((method) => (
                          <option key={method.id} value={method.id}>
                            {method.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="space-y-1.5">
                    <span className="text-sm font-medium">Причина</span>
                    <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} placeholder="Например: не подошёл размер" />
                  </label>
                </div>
              </>
            ) : null}
            {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
            <div className="flex gap-2">
              <Button variant="outline" onClick={onClose} disabled={busy}>
                Отмена
              </Button>
              <span className="flex-1" />
              {receipt ? (
                <Button disabled={busy || items.length === 0 || tooMany || !reason.trim() || !till.net.online} onClick={() => void submit()}>
                  {busy ? <Loader2 className="animate-spin" /> : <Undo2 />}
                  Оформить возврат
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
