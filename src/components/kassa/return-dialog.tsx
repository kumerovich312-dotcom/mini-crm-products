"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, CheckCircle2, Clock, Loader2, Search, Undo2, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import type { PosReceipt, PosReturnAnswer } from "@/modules/pos/types";

import { TillApiError, tillApi } from "./api";
import { dateTimeText, findLocalSale, fmt, localReturnSource, money2, qty, returnLineAmount, serverReturnSource, tillMethods, type ReturnSource } from "./logic";
import { KEEP_DAYS, newId, type TillReturn } from "./store";
import type { Till } from "./till-app";

/**
 * Goods back by the receipt number. With internet the system finds the receipt (of any till) and writes the
 * return at once. Without it — a receipt of this till from this computer: the return is kept here and goes
 * to the system by itself, like a receipt.
 */
export function ReturnDialog({ till, initialNumber, onClose }: { till: Till; initialNumber: string; onClose: () => void }) {
  const { data } = till;
  const unit = data.company.unit;
  // Money goes back the same two ways the till takes it: cash or «Безналичная оплата».
  const { cash, card } = tillMethods(data.methods);
  const ways = [cash ? { id: cash.id, name: "Наличные" } : null, card ? { id: card.id, name: "Безналичная оплата" } : null].filter((way) => way !== null);
  const [number, setNumber] = useState(initialNumber);
  const [source, setSource] = useState<ReturnSource | null>(null);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [methodId, setMethodId] = useState(ways[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // goods: something went back on the shelf; a return of services alone moves no stock.
  const [done, setDone] = useState<{ amount: number; refunded: number; queued: boolean; goods: boolean } | null>(null);
  const serviceIds = useMemo(
    () => new Set(data.products.filter((product) => product.service).flatMap((product) => product.variants.map((variant) => variant.id))),
    [data.products],
  );
  // One id for this return: pressing twice, or sending again after a lost connection, does not return twice.
  const [returnId] = useState(newId);
  const record = till.returns.find((entry) => entry.id === returnId) ?? null;

  const find = async (event?: React.FormEvent, text = number) => {
    event?.preventDefault();
    const typed = text.trim();
    if (!typed) return;
    setBusy(true);
    setError(null);
    setSource(null);
    setPicked({});
    try {
      const local = findLocalSale(till.sales, typed, data.register.code);
      if (local?.state === "error") {
        setError(`Чек ${local.numberText} не принят системой — возврат по нему не оформить. Откройте его в «Смена и чеки» и отправьте снова.`);
        return;
      }
      // Not in the system yet: only this computer knows it.
      if (local?.state === "pending") {
        setSource(localReturnSource(local, till.returns));
        return;
      }
      if (till.net.online || !local) {
        try {
          const answer = await tillApi<{ receipt: PosReceipt }>(`receipt?number=${encodeURIComponent(local?.serverNumber ?? typed)}`, { token: till.token });
          setSource(serverReturnSource(answer.receipt, local));
          return;
        } catch (caught) {
          const lost = !(caught instanceof TillApiError) || caught.status === 0;
          if (!lost) {
            setError(caught instanceof Error ? caught.message : "Чек не найден.");
            return;
          }
          if (!local) {
            setError(`Нет связи с системой, а на этой кассе такого чека нет. Без интернета находятся только чеки этой кассы за последние ${KEEP_DAYS} дней.`);
            return;
          }
        }
      }
      setSource(localReturnSource(local, till.returns));
    } finally {
      setBusy(false);
    }
  };

  const items = source
    ? source.lines
        .map((line) => ({ line, quantity: Number((picked[line.position] ?? "").replace(",", ".")) }))
        .filter((entry) => Number.isFinite(entry.quantity) && entry.quantity > 0)
    : [];
  const tooMany = items.some((entry) => entry.quantity > entry.line.quantity - entry.line.returned + 1e-9);
  const amount = money2(items.reduce((sum, entry) => sum + returnLineAmount(entry.line, entry.quantity), 0));
  const money = source ? money2(Math.min(amount, source.canRefund)) : 0;

  const submit = async () => {
    if (!source || items.length === 0 || tooMany) return;
    if (!reason.trim()) return setError("Напишите причину возврата.");
    setBusy(true);
    setError(null);
    const goodsBack = items.some(({ line }) => !serviceIds.has(line.variantId));
    const methodForMoney = money > 0 ? methodId : null;
    const draft: TillReturn = {
      id: returnId,
      input: {
        id: returnId,
        orderId: source.orderId,
        deviceSaleId: source.kind === "local" ? (source.sale?.id ?? null) : null,
        sellerId: till.cashier.userId,
        items: items.map(({ line, quantity }) =>
          source.kind === "server"
            ? { orderItemId: line.orderItemId, variantId: line.variantId, quantity }
            : { position: line.position, variantId: line.variantId, quantity },
        ),
        methodId: methodForMoney,
        reason: reason.trim(),
      },
      saleId: source.sale?.id ?? null,
      receiptNumber: source.number,
      returnedAt: new Date().toISOString(),
      sellerName: till.cashier.name,
      customerName: source.customerName,
      lines: items.map(({ line, quantity }) => ({
        position: line.position,
        variantId: line.variantId,
        name: line.name,
        label: line.label,
        quantity,
        amount: returnLineAmount(line, quantity),
      })),
      amount,
      refunded: money,
      methodId: methodForMoney,
      state: "pending",
      error: null,
      sentAt: null,
    };
    try {
      if (source.kind === "server") {
        try {
          const answer = await tillApi<PosReturnAnswer>("return", { token: till.token, body: draft.input });
          await till.addReturn({
            ...draft,
            state: "sent",
            sentAt: new Date().toISOString(),
            receiptNumber: answer.number,
            amount: answer.amount,
            refunded: answer.refunded,
          });
          setDone({ amount: answer.amount, refunded: answer.refunded, queued: false, goods: goodsBack });
          void till.sync();
          return;
        } catch (caught) {
          if (caught instanceof TillApiError && caught.status !== 0) throw caught;
          // The connection was lost on the way: the return stays here and goes by itself (written once).
        }
      }
      // Made without the system: it keeps the time and the money handed back.
      await till.addReturn({ ...draft, input: { ...draft.input, returnedAt: draft.returnedAt, refund: money } });
      setDone({ amount, refunded: money, queued: true, goods: goodsBack });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось оформить возврат.");
    } finally {
      setBusy(false);
    }
  };

  // The receipt number given from the shift screen: look it up at once.
  useEffect(() => {
    if (initialNumber) void find(undefined, initialNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the dialog opens
  }, []);

  const methodText = methodForText(methodId, cash?.id ?? null, data.methods);

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-[620px]">
        {done ? (
          <div className="space-y-4 p-4 sm:p-6">
            <span className="flex size-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 className="size-7" />
            </span>
            <DialogTitle className="text-xl font-semibold">Возврат по чеку {source?.number} оформлен</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {done.goods ? `Товар снова на «${data.register.pointName}».` : "Вернули услугу: остатки на складе не менялись."}
            </DialogDescription>
            <div className="rounded-xl border bg-slate-50 p-4 text-sm">
              {done.refunded > 0 ? (
                <p className="text-base">
                  Отдайте покупателю <b className="text-xl">{fmt(done.refunded)} {unit}</b>
                  {methodText}.
                </p>
              ) : (
                <p>Деньги не возвращаются: чек был не оплачен.</p>
              )}
              {done.amount > done.refunded + 0.004 ? <p className="mt-1 text-muted-foreground">{fmt(done.amount - done.refunded)} {unit} — уменьшили долг клиента.</p> : null}
            </div>
            {done.queued ? (
              record?.state === "sent" ? (
                <p className="flex items-center gap-2 text-sm text-emerald-700">
                  <Check className="size-4" />
                  Возврат уже в системе.
                </p>
              ) : (
                <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <Clock className="mt-0.5 size-4 shrink-0" />
                  Возврат сохранён на этой кассе и уйдёт в систему сам, когда будет связь. Его видно в «Смена и чеки».
                </p>
              )
            ) : null}
            <Button className="w-full" autoFocus onClick={onClose}>
              Готово
            </Button>
          </div>
        ) : (
          <div className="space-y-4 p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                <Undo2 className="size-5" />
              </span>
              <div>
                <DialogTitle className="text-lg font-semibold">Возврат по чеку</DialogTitle>
                <DialogDescription className="text-sm text-muted-foreground">По номеру чека: {data.register.code}-0015 или просто 15 для этой кассы.</DialogDescription>
              </div>
            </div>
            {!till.net.online ? (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <WifiOff className="mt-0.5 size-4 shrink-0" />
                Нет интернета: найдутся чеки этой кассы за последние {KEEP_DAYS} дней. Возврат сохранится на кассе и уйдёт в систему сам.
              </p>
            ) : null}
            <form className="flex gap-2" onSubmit={(event) => void find(event)}>
              <Input value={number} onChange={(event) => setNumber(event.target.value)} placeholder="Номер чека" autoFocus={!initialNumber} className="h-11 font-mono" />
              <Button type="submit" variant="outline" className="h-11" disabled={busy || !number.trim()}>
                {busy && !source ? <Loader2 className="animate-spin" /> : <Search />}
                Найти
              </Button>
            </form>

            {source ? (
              <>
                <div className="rounded-xl border">
                  <div className="flex items-center justify-between gap-3 border-b bg-slate-50 px-4 py-2 text-sm">
                    <b>Чек {source.number}</b>
                    <span className="text-right text-muted-foreground">
                      {dateTimeText(source.soldAt)} · {source.customerName} · {fmt(source.total)} {unit}
                    </span>
                  </div>
                  {source.lines.map((line) => {
                    const max = Math.round((line.quantity - line.returned) * 1000) / 1000;
                    return (
                      <div key={line.position} className="flex items-center gap-3 border-b px-4 py-2.5 text-sm last:border-b-0">
                        <div className="min-w-0 flex-1">
                          <b className="block truncate font-medium">
                            {line.name}
                            {line.label ? `, ${line.label}` : ""}
                          </b>
                          <small className="text-xs text-muted-foreground">
                            {serviceIds.has(line.variantId) ? "услуга · " : ""}куплено {qty(line.quantity)}
                            {line.returned > 0 ? `, уже вернули ${qty(line.returned)}` : ""} · {fmt(line.net / line.quantity)} {unit}/шт
                          </small>
                        </div>
                        {max > 0 ? (
                          <div className="flex items-center gap-2">
                            <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setPicked((current) => ({ ...current, [line.position]: String(max) }))}>
                              все
                            </button>
                            <input
                              value={picked[line.position] ?? ""}
                              onChange={(event) => setPicked((current) => ({ ...current, [line.position]: event.target.value.replace(/[^\d.,]/g, "") }))}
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
                {source.kind === "local" ? (
                  <p className="flex items-start gap-2 text-xs text-muted-foreground">
                    <Clock className="mt-0.5 size-3.5 shrink-0" />
                    Чек с этой кассы: возврат сохранится здесь и уйдёт в систему вместе с чеками.
                  </p>
                ) : null}
                {tooMany ? <p className="text-sm text-red-600">Вернуть больше, чем купили, нельзя.</p> : null}
                {items.length > 0 && !tooMany ? (
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    На сумму <b>{fmt(amount)} {unit}</b>
                    {money > 0 ? (
                      <>
                        , отдать деньгами — <b>{fmt(money)}</b>
                        {money < amount ? `, остальное уменьшит долг клиента` : ""}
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
                        {ways.map((way) => (
                          <option key={way.id} value={way.id}>
                            {way.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="space-y-1.5">
                    <span className="text-sm font-medium">Причина</span>
                    <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} placeholder="Например: брак или не подошёл" />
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
              {source ? (
                <Button disabled={busy || items.length === 0 || tooMany || !reason.trim()} onClick={() => void submit()}>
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

function methodForText(methodId: string, cashId: string | null, methods: Till["data"]["methods"]): string {
  if (methodId === cashId) return " наличными";
  const name = methods.find((method) => method.id === methodId)?.name;
  return name ? ` (${name})` : "";
}
