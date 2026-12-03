"use client";

import { useEffect, useMemo, useState } from "react";
import { Banknote, CheckCircle2, CreditCard, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PosMethod } from "@/modules/pos/types";

import { fmt, money2, parseSum, qty, quickMethods } from "./logic";
import type { TillCustomerChoice } from "./store";

export type PayResult = {
  payments: Array<{ methodId: string; amount: number }>;
  cashGiven: number | null;
  print: boolean;
  whatsapp: boolean;
};

type Mode = { kind: "method"; id: string } | { kind: "split" } | { kind: "debt" };

const PRINT_KEY = "kassa.print";

/** Round sums a buyer is likely to hand over: 8 880 → 8 900, 9 000, 10 000. */
function handOver(total: number): number[] {
  const steps = [100, 500, 1000, 5000];
  const values = new Set<number>();
  for (const step of steps) {
    const value = Math.ceil(total / step) * step;
    if (value > total) values.add(value);
  }
  return [...values].sort((a, b) => a - b).slice(0, 3);
}

export function PayDialog({
  open,
  total,
  pieces,
  positions,
  customer,
  methods,
  methodId,
  unit,
  onClose,
  onPay,
}: {
  open: boolean;
  total: number;
  pieces: number;
  positions: number;
  customer: TillCustomerChoice;
  methods: PosMethod[];
  methodId: string;
  unit: string;
  onClose: () => void;
  onPay: (result: PayResult) => Promise<void>;
}) {
  const quick = useMemo(() => quickMethods(methods), [methods]);
  const more = useMemo(() => methods.filter((method) => !quick.some((entry) => entry.id === method.id)), [methods, quick]);
  const cash = methods.find((method) => method.place === "cash") ?? null;
  const [mode, setMode] = useState<Mode>({ kind: "method", id: methodId });
  const [given, setGiven] = useState("");
  const [split, setSplit] = useState<Record<string, string>>({});
  const [print, setPrint] = useState(true);
  const [whatsapp, setWhatsapp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const named = customer.kind !== "retail";
  const phone = customer.kind === "retail" ? null : customer.phone;

  useEffect(() => {
    if (!open) return;
    setMode({ kind: "method", id: methodId || cash?.id || methods[0]?.id || "" });
    setGiven("");
    setSplit({});
    setError(null);
    setBusy(false);
    setWhatsapp(false);
    setPrint(window.localStorage.getItem(PRINT_KEY) !== "0");
  }, [cash?.id, methodId, methods, open]);

  const isCash = mode.kind === "method" && mode.id === cash?.id;
  const givenValue = given.trim() ? parseSum(given) : total;
  const change = isCash && Number.isFinite(givenValue) ? money2(givenValue - total) : 0;
  const splitPaid = money2(Object.values(split).reduce((sum, text) => sum + (Number.isFinite(parseSum(text)) ? parseSum(text) : 0), 0));
  const splitRest = money2(total - splitPaid);

  let problem: string | null = null;
  if (mode.kind === "method" && isCash && (!Number.isFinite(givenValue) || givenValue < total)) problem = "Получено меньше суммы чека. Остаток — «Несколько способов» или «В долг».";
  if (mode.kind === "split") {
    if (Object.values(split).some((text) => text.trim() && !Number.isFinite(parseSum(text)))) problem = "Проверьте суммы.";
    else if (splitRest < 0) problem = "Оплачено больше суммы чека.";
    else if (splitRest > 0 && !named) problem = "Остаток в долг — только на клиента с именем. Укажите покупателя.";
  }
  if (mode.kind === "debt" && !named) problem = "В долг — только на клиента с именем.";

  const result = (): PayResult | null => {
    if (problem) return null;
    if (mode.kind === "debt") return { payments: [], cashGiven: null, print, whatsapp };
    if (mode.kind === "split") {
      const payments = Object.entries(split)
        .map(([id, text]) => ({ methodId: id, amount: money2(parseSum(text)) }))
        .filter((payment) => Number.isFinite(payment.amount) && payment.amount > 0);
      return { payments, cashGiven: null, print, whatsapp };
    }
    return { payments: [{ methodId: mode.id, amount: total }], cashGiven: isCash ? money2(givenValue) : null, print, whatsapp };
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const ready = result();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    window.localStorage.setItem(PRINT_KEY, print ? "1" : "0");
    try {
      await onPay(ready);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось сохранить продажу.");
      setBusy(false);
    }
  };

  const tab = (active: boolean, disabled = false) =>
    cn(
      "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
      active ? "bg-white text-primary shadow-sm" : "text-slate-600 hover:text-foreground",
      disabled && "cursor-not-allowed opacity-40 hover:text-slate-600",
    );
  const moreActive = mode.kind === "method" && more.some((method) => method.id === mode.id);

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-[620px]">
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <div className="space-y-4 p-6 pb-4">
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-blue-50 text-primary">
                <CreditCard className="size-5" />
              </span>
              <div>
                <DialogTitle className="text-lg font-semibold">Оплата</DialogTitle>
                <DialogDescription className="text-sm text-muted-foreground">
                  {customer.kind === "retail" ? "Розничный покупатель" : customer.name} · {positions} поз., {qty(pieces)} шт
                </DialogDescription>
              </div>
            </div>
            <p className="flex items-baseline gap-3">
              <span className="text-sm text-muted-foreground">К оплате</span>
              <b className="text-3xl tabular-nums">{fmt(total)}</b>
              <span className="text-sm text-muted-foreground">{unit}</span>
            </p>
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {quick.map((method) => (
                <button key={method.id} type="button" className={tab(mode.kind === "method" && mode.id === method.id)} onClick={() => setMode({ kind: "method", id: method.id })}>
                  {method.place === "cash" ? <Banknote className="mr-1.5 inline size-4" /> : null}
                  {method.name}
                </button>
              ))}
              {more.length > 0 ? (
                <select
                  aria-label="Другие способы"
                  value={moreActive && mode.kind === "method" ? mode.id : ""}
                  onChange={(event) => event.target.value && setMode({ kind: "method", id: event.target.value })}
                  className={cn(tab(moreActive), "cursor-pointer appearance-none bg-transparent pr-2", moreActive && "bg-white")}
                >
                  <option value="">Ещё…</option>
                  {more.map((method) => (
                    <option key={method.id} value={method.id}>
                      {method.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <button type="button" className={tab(mode.kind === "split")} onClick={() => setMode({ kind: "split" })}>
                Несколько способов
              </button>
              <button
                type="button"
                className={tab(mode.kind === "debt", !named)}
                title={named ? undefined : "В долг — только на клиента с именем"}
                onClick={() => named && setMode({ kind: "debt" })}
              >
                В долг
              </button>
            </div>

            {isCash ? (
              <div className="space-y-2">
                <label className="block text-sm font-medium" htmlFor="kassa-given">
                  Получено от покупателя
                </label>
                <div className="flex h-14 items-center rounded-xl border-2 border-primary px-4">
                  <input
                    id="kassa-given"
                    autoFocus
                    value={given}
                    onChange={(event) => setGiven(event.target.value.replace(/[^\d\s.,]/g, ""))}
                    inputMode="decimal"
                    placeholder={fmt(total)}
                    className="flex-1 bg-transparent text-2xl font-semibold tabular-nums outline-none placeholder:text-slate-300"
                  />
                  <span className="text-sm font-medium text-muted-foreground">{unit}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setGiven("")} className={cn("rounded-lg border px-3 py-1.5 text-sm", !given.trim() && "border-primary bg-blue-50 text-primary")}>
                    без сдачи · {fmt(total)}
                  </button>
                  {handOver(total).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setGiven(String(value))}
                      className={cn("rounded-lg border px-3 py-1.5 text-sm tabular-nums", parseSum(given) === value && "border-primary bg-blue-50 text-primary")}
                    >
                      {fmt(value)}
                    </button>
                  ))}
                </div>
                {change > 0 ? (
                  <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                    <span className="text-sm text-emerald-800">Сдача</span>
                    <b className="text-2xl tabular-nums text-emerald-700">
                      {fmt(change)} {unit}
                    </b>
                  </div>
                ) : null}
              </div>
            ) : null}

            {mode.kind === "method" && !isCash ? (
              <div className="flex items-center gap-3 rounded-xl border bg-slate-50 px-4 py-3 text-sm">
                <CheckCircle2 className="size-5 text-primary" />
                <span>
                  {methods.find((method) => method.id === mode.id)?.name}: <b>{fmt(total)} {unit}</b>. Проверьте, что деньги пришли, — и проводите.
                </span>
              </div>
            ) : null}

            {mode.kind === "split" ? (
              <div className="space-y-2">
                {methods.map((method) => (
                  <label key={method.id} className="flex items-center gap-3">
                    <span className="w-44 truncate text-sm">{method.name}</span>
                    <input
                      value={split[method.id] ?? ""}
                      onChange={(event) => setSplit((current) => ({ ...current, [method.id]: event.target.value.replace(/[^\d\s.,]/g, "") }))}
                      inputMode="decimal"
                      placeholder="0"
                      className="h-10 flex-1 rounded-lg border px-3 text-right tabular-nums outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      className="whitespace-nowrap text-xs font-medium text-primary hover:underline disabled:opacity-40"
                      disabled={splitRest <= 0}
                      onClick={() => setSplit((current) => ({ ...current, [method.id]: String(money2((parseSum(current[method.id] ?? "") || 0) + splitRest)) }))}
                    >
                      остаток
                    </button>
                  </label>
                ))}
                <p className={cn("rounded-lg px-3 py-2 text-sm", splitRest > 0 ? "bg-amber-50 text-amber-800" : splitRest < 0 ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800")}>
                  {splitRest > 0 ? `Не оплачено ${fmt(splitRest)} ${unit}${named ? " — запишется в долг клиента" : ""}` : splitRest < 0 ? `Больше суммы чека на ${fmt(-splitRest)}` : "Сумма сходится"}
                </p>
              </div>
            ) : null}

            {mode.kind === "debt" ? (
              <p className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900">
                Весь чек <b>{fmt(total)} {unit}</b> — в долг клиента «{customer.kind !== "retail" ? customer.name : ""}». Долг будет виден в его карточке в CRM.
              </p>
            ) : null}

            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={print} onChange={(event) => setPrint(event.target.checked)} className="size-4 accent-primary" />
                Печатать чек
              </label>
              <label className={cn("inline-flex items-center gap-2", !phone && "text-muted-foreground")}>
                <input type="checkbox" checked={whatsapp} disabled={!phone} onChange={(event) => setWhatsapp(event.target.checked)} className="size-4 accent-primary" />
                Чек в WhatsApp{!phone ? " — укажите клиента с телефоном" : ""}
              </label>
            </div>
            {problem && (mode.kind !== "method" || isCash) && (mode.kind !== "method" || given.trim()) ? <p className="text-sm text-red-600">{problem}</p> : null}
            {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
          </div>
          <div className="flex items-center gap-2 border-t bg-slate-50 px-6 py-4">
            <span className="flex-1 text-xs text-muted-foreground">«В долг» — только на клиента с именем</span>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Назад
            </Button>
            <Button type="submit" disabled={busy || problem !== null}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Провести продажу
              <kbd className="rounded border border-white/40 px-1.5 text-[11px] font-semibold">Enter</kbd>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
