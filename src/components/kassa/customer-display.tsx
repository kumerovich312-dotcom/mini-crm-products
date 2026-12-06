"use client";

import { useEffect, useRef, useState } from "react";
import { Banknote, Check, CreditCard, MapPin, MonitorSmartphone, Phone } from "lucide-react";

import { formatPhone } from "@/lib/phone";
import { cn } from "@/lib/utils";

import { DISPLAY_CHANNEL, SILENCE_MS, type DisplayMessage, type DisplayShop, type DisplayState } from "./display-link";
import { fmt, plural, qty } from "./logic";

// The customer display: a second window of the till on a small screen turned to the buyer.
// It shows what the till sends: the receipt and the total, the shop's QR for a cashless payment,
// the change for cash, «Спасибо» after the sale. Nothing here talks to the server.

const SHOP_KEY = "kassa.display.shop";
/** «Спасибо за покупку» stays this long, then the idle screen. */
const THANKS_MS = 20_000;

// A 7–10" screen: every size here is in rem, and rem follows the window (16 px at 1024×600).
const SCALE_CSS = `
html { font-size: min(1.5625vw, 2.6667vh); }
@media (orientation: portrait) { html { font-size: min(2.6vw, 1.6vh); } }
`;

const resting = (state: DisplayState): DisplayState => ({ ...state, lines: [], lastKey: null, pay: null, done: null });

function savedShop(): DisplayShop | null {
  try {
    const text = window.localStorage.getItem(SHOP_KEY);
    return text ? (JSON.parse(text) as DisplayShop) : null;
  } catch {
    return null;
  }
}

export function CustomerDisplay() {
  const [state, setState] = useState<DisplayState | null>(null);
  const [shop, setShop] = useState<DisplayShop | null>(null);
  const [thanked, setThanked] = useState<string | null>(null);
  const [hint, setHint] = useState(true);

  useEffect(() => {
    document.title = "Экран покупателя";
    setShop(savedShop());
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(DISPLAY_CHANNEL);
    let heard = 0;
    channel.onmessage = (event: MessageEvent<DisplayMessage>) => {
      const message = event.data;
      heard = Date.now();
      if (message?.type === "state") {
        setState(message.state);
        setShop(message.state.shop);
        try {
          window.localStorage.setItem(SHOP_KEY, JSON.stringify(message.state.shop));
        } catch {
          // The name of the shop is then asked from the till again after a reload.
        }
      } else if (message?.type === "ping") {
        channel.postMessage({ type: "hello" } satisfies DisplayMessage);
      } else if (message?.type === "rest") {
        setState((current) => (current ? resting(current) : current));
      }
    };
    channel.postMessage({ type: "hello" } satisfies DisplayMessage);
    // The till window was closed without a word: a receipt left on the screen would be nobody's.
    const watch = window.setInterval(() => {
      if (heard && Date.now() - heard > SILENCE_MS) {
        heard = 0;
        setState((current) => (current ? resting(current) : current));
      }
    }, 5_000);
    const bye = () => channel.postMessage({ type: "bye" } satisfies DisplayMessage);
    window.addEventListener("pagehide", bye);
    return () => {
      window.clearInterval(watch);
      window.removeEventListener("pagehide", bye);
      bye();
      channel.close();
    };
  }, []);

  // The screen must not go dark while the shop works.
  useEffect(() => {
    type Lock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<Lock> } };
    let lock: Lock | null = null;
    const hold = () => {
      if (document.visibilityState !== "visible" || !nav.wakeLock) return;
      nav.wakeLock
        .request("screen")
        .then((next) => (lock = next))
        .catch(() => undefined);
    };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      document.removeEventListener("visibilitychange", hold);
      void lock?.release().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    // Already over the whole screen (F11, a kiosk): nothing to advise.
    if (document.fullscreenElement || window.innerHeight >= window.screen.height) return setHint(false);
    const timer = window.setTimeout(() => setHint(false), 30_000);
    return () => window.clearTimeout(timer);
  }, []);

  const doneNumber = state?.done?.number ?? null;
  useEffect(() => {
    if (!doneNumber) return;
    const timer = window.setTimeout(() => setThanked(doneNumber), THANKS_MS);
    return () => window.clearTimeout(timer);
  }, [doneNumber]);

  const fullscreen = () => {
    setHint(false);
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  const done = state?.done && state.done.number !== thanked ? state.done : null;
  const stage = !state || !shop ? "idle" : done ? "thanks" : state.pay ? "pay" : state.lines.length > 0 ? "cart" : "idle";

  return (
    <div className="flex h-screen cursor-default select-none flex-col overflow-hidden bg-[#f3f6fb] text-slate-900" onClick={fullscreen}>
      <style>{SCALE_CSS}</style>
      {!shop ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <span className="grid size-[6.5rem] place-items-center rounded-[1.8rem] bg-blue-50 text-blue-600">
            <MonitorSmartphone className="size-[3.2rem]" />
          </span>
          <h1 className="text-[2.4rem] font-bold leading-tight">Экран покупателя</h1>
          <p className="max-w-[36rem] text-[1.25rem] text-slate-500">Ждём кассу. Откройте кассу в этом же браузере и войдите — покупки появятся здесь сами.</p>
        </div>
      ) : (
        <>
          <header className="flex items-center gap-3 border-b bg-white px-6 py-3">
            <Mark shop={shop} className="size-9 rounded-[0.6rem] text-[1.1rem]" />
            <b className="truncate text-[1.15rem]">{shop.name}</b>
            <span className="flex-1" />
            <small className="whitespace-nowrap text-[0.85rem] text-slate-500">
              {stage === "cart" || stage === "pay" ? (shop.seller ? `Продавец: ${shop.seller}` : shop.register) : shop.register}
            </small>
          </header>
          {stage === "idle" ? <Idle shop={shop} /> : null}
          {stage === "thanks" && done ? <Thanks shop={shop} done={done} /> : null}
          {(stage === "cart" || stage === "pay") && state ? <Sale state={state} shop={shop} /> : null}
        </>
      )}
      {hint ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-3 flex justify-center">
          <span className="rounded-full bg-slate-900/80 px-4 py-1.5 text-[0.85rem] text-white">Нажмите на экран — он развернётся целиком</span>
        </div>
      ) : null}
    </div>
  );
}

function Mark({ shop, className }: { shop: DisplayShop; className: string }) {
  return shop.logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={shop.logo} alt="" className={cn("shrink-0 bg-white object-cover", className)} />
  ) : (
    <span className={cn("grid shrink-0 place-items-center bg-blue-600 font-bold text-white", className)}>{(shop.name.trim()[0] ?? "М").toUpperCase()}</span>
  );
}

function Foot({ shop }: { shop: DisplayShop }) {
  if (!shop.address && !shop.phone) return null;
  return (
    <div className="flex flex-wrap justify-center gap-x-8 gap-y-1 px-6 pb-5 pt-3 text-base text-slate-500">
      {shop.address ? (
        <span className="inline-flex items-center gap-2">
          <MapPin className="size-[1em]" />
          {shop.address}
        </span>
      ) : null}
      {shop.phone ? (
        <span className="inline-flex items-center gap-2">
          <Phone className="size-[1em]" />
          {formatPhone(shop.phone)}
        </span>
      ) : null}
    </div>
  );
}

function Idle({ shop }: { shop: DisplayShop }) {
  return (
    <>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <Mark shop={shop} className="size-28 rounded-[1.8rem] text-[3.6rem] shadow-[0_14px_34px_rgba(37,99,235,.3)]" />
        <h1 className="mt-1 text-[3rem] font-bold leading-tight">Добро пожаловать!</h1>
        <p className="text-[1.35rem] text-slate-500">Здесь вы увидите свои покупки и сумму</p>
        {shop.note ? <div className="mt-3 max-w-[90%] rounded-full border bg-white px-6 py-[0.7rem] text-[1.15rem] font-semibold text-blue-700">{shop.note}</div> : null}
      </div>
      <Foot shop={shop} />
    </>
  );
}

function Thanks({ shop, done }: { shop: DisplayShop; done: NonNullable<DisplayState["done"]> }) {
  const debt = Math.max(0, Math.round((done.total - done.paid) * 100) / 100);
  return (
    <>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <span className="grid size-[6.5rem] place-items-center rounded-full bg-emerald-50 text-emerald-600">
          <Check className="size-[3.4rem]" strokeWidth={2.5} />
        </span>
        <h1 className="mt-1 text-[3rem] font-bold leading-tight">Спасибо за покупку!</h1>
        <p className="text-[1.35rem] text-slate-500">Ждём вас снова</p>
        <div className="inline-flex flex-wrap justify-center gap-x-6 gap-y-1 rounded-2xl border bg-white px-6 py-[0.9rem] text-[1.15rem] text-slate-500">
          {done.paid > 0 ? (
            <span>
              Оплачено{" "}
              <b className="text-slate-900">
                {fmt(done.paid)} {shop.unit}
              </b>
            </span>
          ) : null}
          <span>{done.how}</span>
          {debt > 0 ? (
            <span>
              В долг{" "}
              <b className="text-slate-900">
                {fmt(debt)} {shop.unit}
              </b>
            </span>
          ) : null}
          {done.change > 0 ? (
            <span>
              Сдача{" "}
              <b className="text-slate-900">
                {fmt(done.change)} {shop.unit}
              </b>
            </span>
          ) : null}
          <span>
            Чек <b className="text-slate-900">{done.number}</b>
          </span>
        </div>
      </div>
      <Foot shop={shop} />
    </>
  );
}

/** The sum in the blue panel: a long one gets smaller digits, so «1 250 000» fits too. */
const totalSize = (text: string) => (text.length <= 5 ? "text-[4.3rem]" : text.length <= 6 ? "text-[3.8rem]" : text.length <= 7 ? "text-[3.3rem]" : text.length <= 9 ? "text-[2.7rem]" : "text-[2.2rem]");

function Sale({ state, shop }: { state: DisplayState; shop: DisplayShop }) {
  const { pay, totals, lines } = state;
  // A part by cash, a part by QR: the buyer transfers only the cashless part.
  const transfer = pay?.how === "card" ? totals.total : pay?.how === "split" && pay.cardPart > 0 ? pay.cardPart : 0;
  const how =
    pay?.how === "cash" ? "Наличные" : pay?.how === "card" ? "Безналичная оплата" : pay?.how === "split" ? "Наличные + безналичная" : pay?.how === "debt" ? "В долг" : null;
  const HowIcon = pay?.how === "cash" ? Banknote : CreditCard;
  const total = fmt(totals.total);
  const count = `${lines.length} ${plural(lines.length, "позиция", "позиции", "позиций")}`;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_21rem] gap-4 px-6 pb-5 pt-4 portrait:grid-cols-1 portrait:grid-rows-[auto_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col overflow-hidden rounded-[1.25rem] border bg-white shadow-[0_1px_2px_rgba(15,23,42,.04),0_6px_20px_rgba(15,23,42,.05)]">
        {transfer > 0 ? (
          <Transfer shop={shop} amount={transfer} cash={pay?.how === "split" ? pay.cashPart : 0} />
        ) : pay?.how === "cash" ? (
          <Cash shop={shop} total={totals.total} given={pay.given} count={`${count} · ${qty(totals.pieces)} шт`} />
        ) : (
          <>
            <Cap left="Ваши покупки" right={count} />
            <Lines state={state} />
          </>
        )}
      </div>
      <div className="flex flex-col gap-[0.55rem] rounded-[1.25rem] bg-gradient-to-br from-blue-500 to-blue-700 px-6 py-[1.4rem] text-white shadow-[0_10px_30px_rgba(37,99,235,.28)] portrait:order-first portrait:py-[1.2rem]">
        <SideRow label="Товаров" value={`${qty(totals.pieces)} шт`} />
        {totals.discount > 0 ? (
          <>
            <SideRow label="Сумма" value={fmt(totals.gross)} />
            <SideRow label="Скидка" value={`−${fmt(totals.discount)}`} />
          </>
        ) : null}
        <div className="flex-1 portrait:hidden" />
        <div className="text-[1.15rem] font-medium text-blue-100">К оплате</div>
        <div className={cn("whitespace-nowrap font-extrabold leading-none tracking-tight tabular-nums", totalSize(total))}>
          {total} <small className="text-2xl font-semibold tracking-normal text-blue-100">{shop.unit}</small>
        </div>
        {how ? (
          <div className="mt-2 inline-flex items-center gap-2 self-start rounded-full bg-white/15 px-[0.9rem] py-[0.4rem] text-base font-semibold">
            <HowIcon className="size-[1.1em]" />
            {how}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Cap({ left, right }: { left: string; right: string }) {
  return (
    <div className="flex justify-between gap-4 px-[1.4rem] pb-[0.6rem] pt-[0.85rem] text-[0.8rem] font-semibold uppercase tracking-wider text-slate-500">
      <span>{left}</span>
      <span>{right}</span>
    </div>
  );
}

function SideRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-[1.1rem] text-blue-100">
      <span>{label}</span>
      <span className="font-semibold tabular-nums text-white">{value}</span>
    </div>
  );
}

function Lines({ state }: { state: DisplayState }) {
  const lastRef = useRef<HTMLDivElement>(null);
  const moved = `${state.lastKey}:${state.lines.length}:${state.totals.pieces}`;
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: "nearest" });
  }, [moved]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]">
      {state.lines.map((line) => {
        const last = line.key === state.lastKey;
        return (
          <div
            key={line.key}
            ref={last ? lastRef : undefined}
            className={cn("grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-[0.1rem] border-t border-slate-100 px-[1.4rem] py-[0.8rem] last:border-b", last && "bg-blue-50")}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <b className="truncate text-[1.3rem] font-semibold">{line.name}</b>
              {last && state.lastFresh ? (
                <span className="shrink-0 rounded-full bg-blue-100 px-2 py-[0.15rem] text-[0.7rem] font-bold uppercase tracking-wider text-blue-600">новый</span>
              ) : null}
            </div>
            <div className="whitespace-nowrap text-right text-[1.45rem] font-bold tabular-nums">{fmt(line.amount)}</div>
            <small className="truncate text-base text-slate-500">
              {line.label ? `${line.label} · ` : ""}
              {fmt(line.price)} × {qty(line.quantity)}
            </small>
            <div className="text-right text-[0.95rem] font-semibold text-emerald-600">{line.discountPercent > 0 ? `скидка ${line.discountPercent}%` : ""}</div>
          </div>
        );
      })}
    </div>
  );
}

function Transfer({ shop, amount, cash }: { shop: DisplayShop; amount: number; cash: number }) {
  const sum = (
    <b className="whitespace-nowrap">
      {fmt(amount)} {shop.unit}
    </b>
  );
  if (!shop.qr) {
    return (
      <>
        <Cap left="Безналичная оплата" right="" />
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 pb-6 text-center">
          <span className="grid size-24 place-items-center rounded-full bg-blue-50 text-blue-600">
            <CreditCard className="size-12" />
          </span>
          <h2 className="text-[1.9rem] font-bold leading-tight">К оплате {sum}</h2>
          <p className="text-[1.2rem] text-slate-500">Карта или перевод — продавец подскажет, как оплатить.</p>
        </div>
      </>
    );
  }
  return (
    <>
      <Cap left="Оплата переводом" right="QR магазина" />
      <div className="grid flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-6 px-[1.4rem] pb-[1.2rem] portrait:grid-cols-1 portrait:content-center portrait:justify-items-center portrait:gap-[1.1rem] portrait:text-center">
        <div className="size-[18rem] rounded-[1.1rem] border bg-white p-[0.9rem] shadow-[0_0_0_0.45rem_#eff6ff] portrait:size-[19rem]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shop.qr} alt="QR для оплаты" className="size-full object-contain" />
        </div>
        <div className="flex flex-col gap-[0.9rem]">
          <h2 className="text-[1.7rem] font-bold leading-tight">Оплата по QR</h2>
          <Step number={1}>Откройте приложение банка</Step>
          <Step number={2}>Отсканируйте этот QR</Step>
          <Step number={3}>Введите сумму {sum}</Step>
          <div className="space-y-1 text-[0.95rem] text-slate-500">
            {shop.payee ? (
              <p>
                Получатель: <b className="font-semibold text-slate-700">{shop.payee}</b>
              </p>
            ) : null}
            {cash > 0 ? (
              <p>
                Остальное наличными:{" "}
                <b className="whitespace-nowrap font-semibold text-slate-700">
                  {fmt(cash)} {shop.unit}
                </b>
              </p>
            ) : null}
            <p>Покажите продавцу экран с оплатой.</p>
          </div>
        </div>
      </div>
    </>
  );
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-left text-[1.15rem]">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-blue-50 font-bold text-blue-600">{number}</span>
      <span>{children}</span>
    </div>
  );
}

function Cash({ shop, total, given, count }: { shop: DisplayShop; total: number; given: number | null; count: string }) {
  // While the cashier is still typing «6000», «6» is not what the buyer handed over.
  const handed = given !== null && given >= total ? given : null;
  const change = handed !== null ? Math.round((handed - total) * 100) / 100 : 0;
  return (
    <>
      <Cap left="Оплата наличными" right={count} />
      <div className="flex flex-1 flex-col justify-center gap-4 px-[1.6rem] pb-[1.4rem]">
        {handed === null ? (
          <CashRow label="К оплате наличными" value={`${fmt(total)} ${shop.unit}`} />
        ) : (
          <>
            <CashRow label="Получено" value={`${fmt(handed)} ${shop.unit}`} />
            {change > 0 ? <CashRow label="Ваша сдача" value={`${fmt(change)} ${shop.unit}`} change /> : <CashRow label="Сдача" value="без сдачи" />}
          </>
        )}
      </div>
    </>
  );
}

function CashRow({ label, value, change }: { label: string; value: string; change?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 rounded-2xl px-[1.3rem] py-4 text-[1.3rem]", change ? "bg-emerald-50 text-emerald-800" : "bg-slate-50 text-slate-500")}>
      <span>{label}</span>
      <b className={cn("whitespace-nowrap tabular-nums", change ? "text-[3.2rem] leading-none text-emerald-700" : "text-[2.2rem] leading-none text-slate-900")}>{value}</b>
    </div>
  );
}
