"use client";

import { useEffect, useRef, useState } from "react";
import { Banknote, CheckCircle2, CreditCard, Loader2 } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PosMethod } from "@/modules/pos/types";

import type { DisplayPay } from "./display-link";
import { fmt, money2, parseSum, plural, qty } from "./logic";
import type { TillCustomerChoice } from "./store";

export type PayResult = {
  payments: Array<{ methodId: string; amount: number }>;
  cashGiven: number | null;
  print: boolean;
  whatsapp: boolean;
};

/** The till knows two ways to pay: cash and «Безналичная оплата» (card, transfer, QR). */
export type PayKind = "cash" | "card";

type Mode = PayKind | "split" | "debt";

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

/** The two big buttons: on the sale screen and in the pay window. */
export function PayKindButtons({
  value,
  cash,
  card,
  onChange,
}: {
  value: PayKind | null;
  cash: PosMethod | null;
  card: PosMethod | null;
  onChange: (value: PayKind) => void;
}) {
  const button = (kind: PayKind, label: string, method: PosMethod | null, Icon: typeof Banknote) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === kind}
      disabled={!method}
      title={method ? undefined : "Этот способ оплаты выключен в настройках денег"}
      onClick={() => onChange(kind)}
      className={cn(
        "flex h-14 items-center justify-center gap-1.5 rounded-xl border px-1.5 text-center text-sm font-semibold leading-tight text-slate-700 transition-colors [@media(max-height:800px)]:h-12",
        value === kind ? "border-primary bg-blue-50 text-blue-700 ring-1 ring-primary" : "hover:bg-slate-50",
        !method && "cursor-not-allowed opacity-40 hover:bg-transparent",
      )}
    >
      <Icon className="size-[18px] shrink-0" />
      {label}
    </button>
  );
  return (
    <div role="radiogroup" aria-label="Способ оплаты" className="grid grid-cols-2 gap-2">
      {button("cash", "Наличные", cash, Banknote)}
      {button("card", "Безналичная оплата", card, CreditCard)}
    </div>
  );
}

const sumInput = (text: string) => text.replace(/[^\d\s.,]/g, "");

export function PayDialog({
  open,
  total,
  pieces,
  positions,
  customer,
  cash,
  card,
  kind,
  unit,
  onKind,
  onStage,
  onClose,
  onPay,
}: {
  open: boolean;
  total: number;
  pieces: number;
  positions: number;
  customer: TillCustomerChoice;
  cash: PosMethod | null;
  card: PosMethod | null;
  kind: PayKind;
  unit: string;
  onKind: (kind: PayKind) => void;
  /** What the customer display should show: how the buyer pays and the sums typed so far; null — the window is closed. */
  onStage?: (stage: DisplayPay | null) => void;
  onClose: () => void;
  onPay: (result: PayResult) => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>(kind);
  const [given, setGiven] = useState("");
  const [splitCash, setSplitCash] = useState("");
  const [splitCard, setSplitCard] = useState("");
  const [print, setPrint] = useState(true);
  const [whatsapp, setWhatsapp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const givenRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const named = customer.kind !== "retail";
  const phone = customer.kind === "retail" ? null : customer.phone;

  const startMode = (): Mode => (kind === "cash" && !cash ? "card" : kind === "card" && !card ? "cash" : kind);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open) return;
    setMode(startMode());
    setGiven("");
    setSplitCash("");
    setSplitCard("");
    setError(null);
    setBusy(false);
    setWhatsapp(false);
    setPrint(window.localStorage.getItem(PRINT_KEY) !== "0");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the window opens: the cashier may switch inside
  }, [open]);

  // Cash: the cursor waits for the sum handed over. Otherwise Enter is right on the button.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => (mode === "cash" ? givenRef.current?.focus() : mode === "card" || mode === "debt" ? submitRef.current?.focus() : undefined), 30);
    return () => window.clearTimeout(timer);
  }, [mode, open]);

  const givenValue = given.trim() ? parseSum(given) : total;
  const change = mode === "cash" && Number.isFinite(givenValue) ? money2(givenValue - total) : 0;
  const partCash = splitCash.trim() ? parseSum(splitCash) : 0;
  const partCard = splitCard.trim() ? parseSum(splitCard) : 0;
  const splitValid = Number.isFinite(partCash) && Number.isFinite(partCard);
  const splitRest = splitValid ? money2(total - partCash - partCard) : 0;

  // The customer display follows the window: the QR for a cashless payment, the change for cash.
  const stageGiven = mode === "cash" && given.trim() && Number.isFinite(givenValue) ? money2(givenValue) : null;
  const stageCash = mode === "split" && splitValid ? money2(partCash) : 0;
  const stageCard = mode === "split" && splitValid ? money2(partCard) : 0;
  useEffect(() => {
    if (!onStage) return;
    if (!open) {
      wasOpen.current = false;
      return onStage(null);
    }
    // Just opened: what was typed last time is still here for a moment and is not for the buyer's eyes.
    if (!wasOpen.current) {
      wasOpen.current = true;
      return onStage({ how: startMode(), given: null, cashPart: 0, cardPart: 0 });
    }
    onStage({ how: mode, given: stageGiven, cashPart: stageCash, cardPart: stageCard });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- startMode matters only at the moment the window opens
  }, [open, mode, stageGiven, stageCash, stageCard, onStage]);

  let problem: string | null = null;
  if (mode === "cash" && (!Number.isFinite(givenValue) || givenValue < total)) {
    problem = "Получено меньше суммы чека. Остаток — «Часть наличными, часть безналичными» или «В долг».";
  }
  if (mode === "split") {
    if (!splitValid) problem = "Проверьте суммы.";
    else if (splitRest < 0) problem = "Оплачено больше суммы чека.";
    else if (splitRest === total) problem = "Укажите, сколько оплачено наличными и сколько безналичными.";
    else if (splitRest > 0 && !named) problem = "Остаток в долг — только на клиента с именем. Укажите покупателя или допишите сумму.";
  }
  if (mode === "debt" && !named) problem = "В долг — только на клиента с именем.";

  const result = (): PayResult | null => {
    if (problem) return null;
    if (mode === "debt") return { payments: [], cashGiven: null, print, whatsapp };
    if (mode === "split") {
      const payments = [
        { methodId: cash?.id ?? "", amount: money2(partCash) },
        { methodId: card?.id ?? "", amount: money2(partCard) },
      ].filter((payment) => payment.methodId && payment.amount > 0);
      return { payments, cashGiven: null, print, whatsapp };
    }
    const method = mode === "cash" ? cash : card;
    if (!method) return null;
    return { payments: [{ methodId: method.id, amount: total }], cashGiven: mode === "cash" ? money2(givenValue) : null, print, whatsapp };
  };

  const submit = async () => {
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

  const chooseKind = (next: PayKind) => {
    setMode(next);
    onKind(next);
  };

  const link = (active: boolean, disabled = false) =>
    cn("font-medium text-primary hover:underline", active && "text-foreground underline", disabled && "cursor-not-allowed text-slate-400 hover:no-underline");
  // The message under a cash sum shows only once the cashier typed one.
  const showProblem = problem !== null && (mode !== "cash" || given.trim() !== "");

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-[540px]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          // Enter — «Провести продажу», wherever the cursor is.
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey) return;
            event.preventDefault();
            void submit();
          }}
          className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6"
        >
          <div>
            <DialogTitle className="text-lg font-semibold">Оплата</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">{customer.kind === "retail" ? "Розничный покупатель" : customer.name}</DialogDescription>
          </div>
          <div className="flex items-baseline justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3">
            <span className="text-sm text-muted-foreground">
              К оплате · {positions} {plural(positions, "позиция", "позиции", "позиций")}, {qty(pieces)} шт
            </span>
            <b className="whitespace-nowrap text-3xl tabular-nums">
              {fmt(total)} <span className="text-sm font-medium text-muted-foreground">{unit}</span>
            </b>
          </div>

          <PayKindButtons value={mode === "cash" || mode === "card" ? mode : null} cash={cash} card={card} onChange={chooseKind} />

          {mode === "cash" ? (
            <div className="space-y-2">
              <label className="block text-[13px] font-medium" htmlFor="kassa-given">
                Получено от покупателя
              </label>
              <div className="flex h-[52px] items-center rounded-xl border-2 border-primary px-3.5 ring-[3px] ring-blue-100">
                <input
                  id="kassa-given"
                  ref={givenRef}
                  value={given}
                  onChange={(event) => setGiven(sumInput(event.target.value))}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={fmt(total)}
                  className="min-w-0 flex-1 bg-transparent text-[22px] font-semibold tabular-nums outline-none placeholder:text-slate-300"
                />
                <span className="text-[13px] font-medium text-muted-foreground">{unit}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setGiven("")}
                  className={cn("h-[34px] rounded-lg border px-3.5 text-sm font-semibold", !given.trim() && "border-primary bg-blue-50 text-blue-700")}
                >
                  Без сдачи
                </button>
                {handOver(total).map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setGiven(String(value))}
                    className={cn("h-[34px] rounded-lg border px-3.5 text-sm font-semibold tabular-nums", parseSum(given) === value && "border-primary bg-blue-50 text-blue-700")}
                  >
                    {fmt(value)}
                  </button>
                ))}
              </div>
              {change > 0 ? (
                <div className="flex items-baseline justify-between rounded-xl bg-emerald-50 px-4 py-3 text-emerald-800">
                  <span>Сдача</span>
                  <b className="text-2xl tabular-nums">
                    {fmt(change)} {unit}
                  </b>
                </div>
              ) : null}
            </div>
          ) : null}

          {mode === "card" ? (
            <div className="flex items-center gap-3 rounded-xl border bg-slate-50 px-4 py-3 text-sm">
              <CheckCircle2 className="size-5 shrink-0 text-primary" />
              <span>
                Карта, перевод или QR — <b className="whitespace-nowrap">{fmt(total)} {unit}</b>. Проверьте, что деньги пришли, и проводите.
              </span>
            </div>
          ) : null}

          {mode === "split" ? (
            <div className="space-y-2">
              <SplitRow label="Наличные" value={splitCash} disabled={!cash} rest={splitValid ? splitRest : 0} unit={unit} onChange={setSplitCash} autoFocus />
              <SplitRow label="Безналичная оплата" value={splitCard} disabled={!card} rest={splitValid ? splitRest : 0} unit={unit} onChange={setSplitCard} />
              {splitValid ? (
                <p className={cn("rounded-lg px-3 py-2 text-sm", splitRest > 0 ? "bg-amber-50 text-amber-800" : splitRest < 0 ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800")}>
                  {splitRest > 0
                    ? `Не оплачено ${fmt(splitRest)} ${unit}${named && splitRest < total ? " — запишется в долг клиента" : ""}`
                    : splitRest < 0
                      ? `Больше суммы чека на ${fmt(-splitRest)} ${unit}`
                      : "Сумма сходится"}
                </p>
              ) : null}
            </div>
          ) : null}

          {mode === "debt" ? (
            <p className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900">
              Весь чек <b className="whitespace-nowrap">{fmt(total)} {unit}</b> — в долг клиента «{customer.kind !== "retail" ? customer.name : ""}». Долг будет виден в его карточке в CRM.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
            <button type="button" className={link(mode === "split", !cash || !card)} disabled={!cash || !card} onClick={() => setMode("split")}>
              Часть наличными, часть безналичными
            </button>
            <button
              type="button"
              className={link(mode === "debt", !named)}
              title={named ? undefined : "В долг — только на клиента с именем: укажите покупателя в чеке"}
              onClick={() => named && setMode("debt")}
            >
              В долг
            </button>
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-slate-700">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={print} onChange={(event) => setPrint(event.target.checked)} className="size-4 accent-primary" />
              Печатать чек
            </label>
            <label className={cn("inline-flex items-center gap-2", phone ? "cursor-pointer" : "text-muted-foreground")} title={phone ? undefined : "Нужен покупатель с телефоном"}>
              <input type="checkbox" checked={whatsapp} disabled={!phone} onChange={(event) => setWhatsapp(event.target.checked)} className="size-4 accent-primary" />
              Отправить в WhatsApp
            </label>
          </div>

          {showProblem ? <p className="text-sm text-red-600">{problem}</p> : null}
          {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}

          <button
            ref={submitRef}
            type="submit"
            disabled={busy || problem !== null}
            className="flex h-[52px] shrink-0 items-center justify-center gap-2.5 rounded-xl bg-emerald-600 text-[17px] font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-5 animate-spin" /> : null}
            Провести продажу
            <kbd className="rounded border border-white/50 px-1.5 text-[11px] font-semibold">Enter</kbd>
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SplitRow({
  label,
  value,
  disabled,
  rest,
  unit,
  autoFocus,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  /** What is still not paid: «остаток» adds it to this row. */
  rest: number;
  unit: string;
  autoFocus?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-3">
      <span className="w-40 shrink-0 text-sm">{label}</span>
      <span className="flex h-11 min-w-0 flex-1 items-center rounded-lg border px-3 focus-within:border-primary">
        <input
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(event) => onChange(sumInput(event.target.value))}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          className="min-w-0 flex-1 bg-transparent text-right text-base font-semibold tabular-nums outline-none placeholder:font-normal placeholder:text-slate-300"
        />
        <span className="ml-2 text-xs text-muted-foreground">{unit}</span>
      </span>
      <button
        type="button"
        className="w-14 whitespace-nowrap text-left text-xs font-medium text-primary hover:underline disabled:text-slate-300 disabled:no-underline"
        disabled={disabled || rest <= 0}
        onClick={() => onChange(String(money2((Number.isFinite(parseSum(value)) ? parseSum(value) : 0) + rest)))}
      >
        остаток
      </button>
    </label>
  );
}
