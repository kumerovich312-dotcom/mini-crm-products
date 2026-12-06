"use client";

// The till app (/kassa): sells in the shop with or without internet. It keeps goods, prices and stock of
// the last exchange, writes receipts and returns here first and sends them to the system when there is a connection.

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { normalizePhone } from "@/lib/phone";
import type { PosBootstrap, PosCashier, PosReturnAnswer, PosSaleCustomer, PosShift, PosSyncResult } from "@/modules/pos/types";

import { TillApiError, checkVerifier, makeVerifier, tillApi } from "./api";
import { BindScreen, LoginScreen, type BindResult } from "./auth-screens";
import { cartTotals, money2, receiptNumber } from "./logic";
import { PrintArea } from "./receipt";
import { SaleScreen } from "./sale-screen";
import * as store from "./store";
import type { CartLine, ParkedCart, TillCustomerChoice, TillDevice, TillReturn, TillSale } from "./store";

export type NetState = {
  online: boolean;
  syncing: boolean;
  lastSyncAt: string | null;
  offlineSince: string | null;
  /** The server answered with an error (not a lost connection). */
  problem: string | null;
};

export type SaleDraft = {
  customer: TillCustomerChoice;
  lines: CartLine[];
  receiptDiscount: number;
  payments: Array<{ methodId: string; amount: number }>;
  cashGiven: number | null;
};

export type Till = {
  data: PosBootstrap;
  cashier: PosCashier;
  token: string;
  sales: TillSale[];
  returns: TillReturn[];
  parked: ParkedCart[];
  net: NetState;
  unbound: boolean;
  completeSale: (draft: SaleDraft) => Promise<TillSale>;
  sync: () => Promise<void>;
  retrySale: (id: string) => Promise<void>;
  /** Keeps a return here (puts the goods back into the stock of the till) and sends it when it can. */
  addReturn: (record: TillReturn) => Promise<void>;
  retryReturn: (id: string) => Promise<void>;
  park: (cart: ParkedCart) => Promise<void>;
  unpark: (id: string) => Promise<void>;
  setShift: (shift: PosShift) => Promise<void>;
  print: (record: TillSale) => void;
  logout: () => Promise<void>;
  rebind: () => Promise<void>;
  saveCart: (cart: store.KvValues["cart"] | null) => void;
  initialCart: store.KvValues["cart"] | null;
};

type Phase = "loading" | "bind" | "login" | "sell" | "nodata" | "broken";

const VERIFIER_DAYS = 30;
/** How often the till tries again while something waits to be sent or there is no connection. */
const FAST_EXCHANGE_MS = 10_000;
const EXCHANGE_MS = 60_000;

/** The key a cashier is remembered by: the phone as stored, or the login as typed. */
const loginKey = (login: string) => normalizePhone(login) ?? login.trim().toLowerCase();

type InstallPrompt = Event & { prompt: () => Promise<void> };

export function TillApp() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [data, setData] = useState<PosBootstrap | null>(null);
  const [device, setDevice] = useState<TillDevice | null>(null);
  const [cashier, setCashier] = useState<PosCashier | null>(null);
  const [sales, setSales] = useState<TillSale[]>([]);
  const [returns, setReturns] = useState<TillReturn[]>([]);
  const [parked, setParked] = useState<ParkedCart[]>([]);
  const [net, setNet] = useState<NetState>({ online: true, syncing: false, lastSyncAt: null, offlineSince: null, problem: null });
  const [unbound, setUnbound] = useState(false);
  const [printing, setPrinting] = useState<TillSale | null>(null);
  const [initialCart, setInitialCart] = useState<store.KvValues["cart"] | null>(null);
  const [install, setInstall] = useState<InstallPrompt | null>(null);

  const dataRef = useRef<PosBootstrap | null>(null);
  const deviceRef = useRef<TillDevice | null>(null);
  const salesRef = useRef<TillSale[]>([]);
  const returnsRef = useRef<TillReturn[]>([]);
  const cashierRef = useRef<PosCashier | null>(null);
  const localLastRef = useRef(0);
  const syncingRef = useRef(false);

  const saveData = useCallback(async (next: PosBootstrap) => {
    dataRef.current = next;
    setData(next);
    await store.kvSet("data", next);
  }, []);

  const replaceSale = useCallback((record: TillSale) => {
    const others = salesRef.current.filter((entry) => entry.id !== record.id);
    salesRef.current = [record, ...others].sort((a, b) => b.sale.soldAt.localeCompare(a.sale.soldAt));
    setSales(salesRef.current);
  }, []);

  const replaceReturn = useCallback((record: TillReturn) => {
    const others = returnsRef.current.filter((entry) => entry.id !== record.id);
    returnsRef.current = [record, ...others].sort((a, b) => b.returnedAt.localeCompare(a.returnedAt));
    setReturns(returnsRef.current);
  }, []);

  const bumpLast = useCallback(async (lastNumber: number) => {
    const current = dataRef.current;
    if (current && lastNumber > current.register.lastNumber) {
      await saveData({ ...current, register: { ...current.register, lastNumber } });
    }
  }, [saveData]);

  const sync = useCallback(async () => {
    const bound = deviceRef.current;
    if (!bound || syncingRef.current) return;
    syncingRef.current = true;
    setNet((current) => ({ ...current, syncing: true }));
    try {
      const pending = salesRef.current.filter((entry) => entry.state === "pending").sort((a, b) => a.sale.soldAt.localeCompare(b.sale.soldAt));
      for (let start = 0; start < pending.length; start += 50) {
        const chunk = pending.slice(start, start + 50);
        const result = await tillApi<PosSyncResult>("sync", { token: bound.token, body: { sales: chunk.map((entry) => entry.sale) }, timeoutMs: 60_000 });
        const byId = new Map(result.results.map((entry) => [entry.id, entry]));
        for (const record of chunk) {
          const answer = byId.get(record.id);
          if (!answer) continue;
          const next: TillSale =
            answer.status === "error"
              ? { ...record, state: "error", error: answer.error ?? "Система не приняла чек." }
              : { ...record, state: "sent", error: null, serverNumber: answer.number ?? record.numberText, sentAt: new Date().toISOString() };
          await store.putSale(next);
          replaceSale(next);
        }
        await bumpLast(result.lastNumber);
      }

      // Returns go after the receipts: a return made without internet may be of a receipt sent just now.
      const waiting = returnsRef.current.filter((entry) => entry.state === "pending").sort((a, b) => a.returnedAt.localeCompare(b.returnedAt));
      for (const record of waiting) {
        const sale = record.saleId ? salesRef.current.find((entry) => entry.id === record.saleId) : undefined;
        if (sale?.state === "pending") continue;
        let next: TillReturn | null = null;
        if (sale?.state === "error") {
          next = { ...record, state: "error", error: `Чек ${sale.numberText} не принят системой — сначала отправьте его снова.` };
        } else {
          try {
            const answer = await tillApi<PosReturnAnswer>("return", { token: bound.token, body: record.input, timeoutMs: 30_000 });
            next = {
              ...record,
              state: "sent",
              error: null,
              sentAt: new Date().toISOString(),
              receiptNumber: answer.number,
              amount: answer.amount,
              refunded: answer.refunded,
            };
          } catch (error) {
            const status = error instanceof TillApiError ? error.status : 0;
            if (status === 0 || status === 401) throw error;
            // The receipt is not in the system yet, or the server failed: try again at the next exchange.
            if (status === 409 || status >= 500) continue;
            next = { ...record, state: "error", error: error instanceof Error ? error.message : "Система не приняла возврат." };
          }
        }
        await store.putReturn(next);
        replaceReturn(next);
      }

      const current = dataRef.current;
      const fresh = await tillApi<PosBootstrap | { unchanged: true; version: string; serverTime: string; shift: PosShift; lastNumber: number }>(
        `bootstrap${current ? `?version=${encodeURIComponent(current.version)}` : ""}`,
        { token: bound.token, timeoutMs: 60_000 },
      );
      if ("unchanged" in fresh) {
        if (current) {
          await saveData({
            ...current,
            serverTime: fresh.serverTime,
            shift: fresh.shift,
            register: { ...current.register, lastNumber: Math.max(current.register.lastNumber, fresh.lastNumber) },
          });
        }
      } else {
        await saveData(fresh);
      }
      const at = new Date().toISOString();
      await store.kvSet("lastSyncAt", at);
      setUnbound(false);
      setNet({ online: true, syncing: false, lastSyncAt: at, offlineSince: null, problem: null });
    } catch (error) {
      const status = error instanceof TillApiError ? error.status : 0;
      if (status === 401) setUnbound(true);
      setNet((current) => ({
        ...current,
        syncing: false,
        online: status !== 0,
        offlineSince: status === 0 ? (current.offlineSince ?? new Date().toISOString()) : null,
        problem: status !== 0 && status !== 401 && error instanceof Error ? error.message : null,
      }));
    } finally {
      syncingRef.current = false;
    }
  }, [bumpLast, replaceReturn, replaceSale, saveData]);

  // Start: what this computer already has.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [bound, saved, session, localLast, lastSyncAt, savedSales, savedReturns, savedParked, cart] = await Promise.all([
          store.kvGet("device"),
          store.kvGet("data"),
          store.kvGet("session"),
          store.kvGet("localLast"),
          store.kvGet("lastSyncAt"),
          store.allSales(),
          store.allReturns(),
          store.allParked(),
          store.kvGet("cart"),
        ]);
        if (cancelled) return;
        salesRef.current = savedSales.sort((a, b) => b.sale.soldAt.localeCompare(a.sale.soldAt));
        setSales(salesRef.current);
        returnsRef.current = savedReturns.sort((a, b) => b.returnedAt.localeCompare(a.returnedAt));
        setReturns(returnsRef.current);
        setParked(savedParked.sort((a, b) => b.parkedAt.localeCompare(a.parkedAt)));
        localLastRef.current = localLast ?? 0;
        setInitialCart(cart ?? null);
        setNet((current) => ({ ...current, lastSyncAt: lastSyncAt ?? null }));
        void store.pruneSales().catch(() => undefined);
        if (!bound) {
          setPhase("bind");
          return;
        }
        deviceRef.current = bound;
        setDevice(bound);
        if (saved) {
          dataRef.current = saved;
          setData(saved);
        }
        if (session) {
          cashierRef.current = session;
          setCashier(session);
        }
        if (!saved) {
          await sync();
          if (!dataRef.current) {
            setPhase("nodata");
            return;
          }
        } else {
          void sync();
        }
        setPhase(session ? "sell" : "login");
      } catch {
        if (!cancelled) setPhase("broken");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sync]);

  // The page keeps working without internet: a service worker keeps its files (only in a production build).
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      void navigator.serviceWorker.getRegistrations().then((list) => list.filter((entry) => entry.scope.includes("/kassa")).forEach((entry) => void entry.unregister()));
      return;
    }
    void navigator.serviceWorker
      .register("/kassa/sw.js", { scope: "/kassa" })
      // After an update of the system the page has new files: keep them too.
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => registration.active?.postMessage("precache"))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallPrompt);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  // Exchange: every minute; every 10 seconds while something waits to be sent or there is no connection
  // (the browser does not always notice the internet is back); when the connection or the window comes back;
  // right after a sale.
  const unsent = sales.some((entry) => entry.state === "pending") || returns.some((entry) => entry.state === "pending");
  const fast = unsent || !net.online;
  useEffect(() => {
    if (phase !== "sell" && phase !== "login") return;
    const tick = () => void sync();
    const visible = () => {
      if (document.visibilityState === "visible") tick();
    };
    const offline = () => setNet((current) => ({ ...current, online: false, offlineSince: current.offlineSince ?? new Date().toISOString() }));
    const timer = window.setInterval(tick, fast ? FAST_EXCHANGE_MS : EXCHANGE_MS);
    window.addEventListener("online", tick);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", tick);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [fast, phase, sync]);

  useEffect(() => {
    if (!printing) return;
    const frame = window.requestAnimationFrame(() => window.print());
    return () => window.cancelAnimationFrame(frame);
  }, [printing]);

  const startSession = useCallback(async (person: PosCashier) => {
    await store.kvSet("session", person);
    cashierRef.current = person;
    setCashier(person);
    setPhase("sell");
  }, []);

  const login = useCallback(
    async (loginText: string, password: string) => {
      const bound = deviceRef.current;
      if (!bound) throw new Error("Касса не привязана.");
      const key = loginKey(loginText);
      try {
        const { cashier: person } = await tillApi<{ cashier: PosCashier }>("login", { token: bound.token, body: { login: loginText, password } });
        const verifier = await makeVerifier(password).catch(() => null);
        const cashiers = { ...((await store.kvGet("cashiers")) ?? {}) };
        for (const [name, entry] of Object.entries(cashiers)) if (entry.cashier.userId === person.userId) delete cashiers[name];
        if (verifier) cashiers[key] = { login: key, ...verifier, cashier: person, savedAt: new Date().toISOString() };
        await store.kvSet("cashiers", cashiers);
        await startSession(person);
        void sync();
      } catch (error) {
        if (error instanceof TillApiError && error.status !== 0) throw error;
        const saved = (await store.kvGet("cashiers"))?.[key];
        if (!saved) throw new Error("Нет связи с сервером. Без интернета войдёт только тот, кто уже входил на этом компьютере.");
        if (Date.now() - Date.parse(saved.savedAt) > VERIFIER_DAYS * 86_400_000) {
          throw new Error("Вы давно не входили с интернетом. Войдите, когда появится связь.");
        }
        if (!(await checkVerifier(password, saved))) throw new Error("Неверный пароль.");
        await startSession(saved.cashier);
      }
    },
    [startSession, sync],
  );

  const bound = useCallback(
    async (result: BindResult) => {
      const next: TillDevice = { token: result.token, registerId: result.registerId, boundAt: new Date().toISOString() };
      await store.kvSet("device", next);
      deviceRef.current = next;
      setDevice(next);
      setUnbound(false);
      void navigator.storage?.persist?.().catch(() => false);
      await sync();
      if (!dataRef.current) {
        setPhase("nodata");
        return;
      }
      try {
        await login(result.login, result.password);
      } catch {
        setPhase("login");
      }
    },
    [login, sync],
  );

  const completeSale = useCallback(
    async (draft: SaleDraft): Promise<TillSale> => {
      const current = dataRef.current;
      const person = cashierRef.current;
      if (!current || !person) throw new Error("Войдите в кассу заново.");
      const number = Math.max(current.register.lastNumber, localLastRef.current) + 1;
      const totals = cartTotals(draft.lines, draft.receiptDiscount);
      const payments = draft.payments.filter((payment) => payment.amount > 0).map((payment) => ({ ...payment, amount: money2(payment.amount) }));
      const paid = money2(payments.reduce((sum, payment) => sum + payment.amount, 0));
      const cashMethod = current.methods.find((method) => method.place === "cash");
      const cashPaid = payments.filter((payment) => payment.methodId === cashMethod?.id).reduce((sum, payment) => sum + payment.amount, 0);
      const customer: PosSaleCustomer =
        draft.customer.kind === "retail"
          ? { kind: "retail" }
          : draft.customer.kind === "existing"
            ? { kind: "existing", id: draft.customer.id, name: draft.customer.name }
            : { kind: "new", id: draft.customer.id, name: draft.customer.name, phone: draft.customer.phone };
      const soldAt = new Date().toISOString();
      const record: TillSale = {
        id: store.newId(),
        sale: {
          id: "",
          number,
          soldAt,
          sellerId: person.userId,
          sellerName: person.name,
          customer,
          items: draft.lines.map((line) => ({
            variantId: line.variantId,
            quantity: line.quantity,
            price: line.price,
            discount: money2(line.discount),
            name: line.name,
            label: line.label || null,
            sku: line.sku || null,
          })),
          discount: money2(draft.receiptDiscount),
          payments,
          cashGiven: draft.cashGiven,
        },
        numberText: receiptNumber(current.register.code, number),
        serverNumber: null,
        state: "pending",
        error: null,
        sentAt: null,
        total: totals.total,
        change: draft.cashGiven !== null ? money2(Math.max(0, draft.cashGiven - cashPaid)) : 0,
        customerName: draft.customer.kind === "retail" ? "Розничный покупатель" : draft.customer.name,
        customerPhone: draft.customer.kind === "retail" ? null : (normalizePhone(draft.customer.phone ?? "") ?? null),
      };
      record.sale.id = record.id;
      await store.putSale(record);
      localLastRef.current = number;
      await store.kvSet("localLast", number);
      replaceSale(record);

      // Until the next exchange the till counts what it sold itself.
      const point = current.register.warehouseId;
      const sold = new Map<string, number>();
      for (const line of draft.lines) sold.set(line.variantId, (sold.get(line.variantId) ?? 0) + line.quantity);
      const debt = money2(Math.max(0, totals.total - paid));
      let customers = current.customers;
      if (draft.customer.kind === "new") {
        const added = draft.customer;
        customers = [{ id: added.id, name: added.name, phone: record.customerPhone, vip: false, purchases: 1, lastAt: soldAt, debt }, ...customers];
      } else if (draft.customer.kind === "existing") {
        const id = draft.customer.id;
        customers = customers.map((entry) => (entry.id === id ? { ...entry, purchases: entry.purchases + 1, lastAt: soldAt, debt: money2(entry.debt + debt) } : entry));
      }
      await saveData({
        ...current,
        version: `${current.version.split("~")[0]}~local`,
        customers,
        // A service has no stock to lower.
        products: current.products.map((product) =>
          !product.service && product.variants.some((variant) => sold.has(variant.id))
            ? {
                ...product,
                variants: product.variants.map((variant) =>
                  sold.has(variant.id) ? { ...variant, stock: { ...variant.stock, [point]: (variant.stock[point] ?? 0) - sold.get(variant.id)! } } : variant,
                ),
              }
            : product,
        ),
      });
      void sync();
      return record;
    },
    [replaceSale, saveData, sync],
  );

  const retrySale = useCallback(
    async (id: string) => {
      const record = salesRef.current.find((entry) => entry.id === id);
      if (!record || record.state !== "error") return;
      const next: TillSale = { ...record, state: "pending", error: null };
      await store.putSale(next);
      replaceSale(next);
      // Returns that waited for this receipt go with it.
      for (const entry of returnsRef.current.filter((item) => item.saleId === id && item.state === "error")) {
        const again: TillReturn = { ...entry, state: "pending", error: null };
        await store.putReturn(again);
        replaceReturn(again);
      }
      await sync();
    },
    [replaceReturn, replaceSale, sync],
  );

  const addReturn = useCallback(
    async (record: TillReturn) => {
      await store.putReturn(record);
      replaceReturn(record);
      // Until the next exchange the till counts the goods back itself, and a smaller debt of the customer.
      const current = dataRef.current;
      if (current) {
        const point = current.register.warehouseId;
        const back = new Map<string, number>();
        for (const line of record.lines) back.set(line.variantId, (back.get(line.variantId) ?? 0) + line.quantity);
        const lowered = money2(record.amount - record.refunded);
        const sale = record.saleId ? salesRef.current.find((entry) => entry.id === record.saleId) : undefined;
        const customerId = sale && sale.sale.customer.kind !== "retail" ? sale.sale.customer.id : null;
        await saveData({
          ...current,
          version: `${current.version.split("~")[0]}~local`,
          customers:
            lowered > 0 && customerId
              ? current.customers.map((entry) => (entry.id === customerId ? { ...entry, debt: Math.max(0, money2(entry.debt - lowered)) } : entry))
              : current.customers,
          products: current.products.map((product) =>
            !product.service && product.variants.some((variant) => back.has(variant.id))
              ? {
                  ...product,
                  variants: product.variants.map((variant) =>
                    back.has(variant.id) ? { ...variant, stock: { ...variant.stock, [point]: (variant.stock[point] ?? 0) + back.get(variant.id)! } } : variant,
                  ),
                }
              : product,
          ),
        });
      }
      if (record.state === "pending") void sync();
    },
    [replaceReturn, saveData, sync],
  );

  const retryReturn = useCallback(
    async (id: string) => {
      const record = returnsRef.current.find((entry) => entry.id === id);
      if (!record || record.state !== "error") return;
      const next: TillReturn = { ...record, state: "pending", error: null };
      await store.putReturn(next);
      replaceReturn(next);
      await sync();
    },
    [replaceReturn, sync],
  );

  const park = useCallback(async (cart: ParkedCart) => {
    await store.putParked(cart);
    setParked((current) => [cart, ...current.filter((entry) => entry.id !== cart.id)]);
  }, []);

  const unpark = useCallback(async (id: string) => {
    await store.deleteParked(id);
    setParked((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const setShift = useCallback(
    async (shift: PosShift) => {
      const current = dataRef.current;
      if (current) await saveData({ ...current, shift });
    },
    [saveData],
  );

  const logout = useCallback(async () => {
    await store.kvDelete("session");
    cashierRef.current = null;
    setCashier(null);
    setPhase("login");
  }, []);

  const rebind = useCallback(async () => {
    // Receipts not sent yet stay here and go with the new key.
    await store.kvDelete("device");
    await store.kvDelete("session");
    deviceRef.current = null;
    setDevice(null);
    cashierRef.current = null;
    setCashier(null);
    setPhase("bind");
  }, []);

  const saveCart = useCallback((cart: store.KvValues["cart"] | null) => {
    void (cart && cart.lines.length > 0 ? store.kvSet("cart", cart) : store.kvDelete("cart")).catch(() => undefined);
  }, []);

  const print = useCallback((record: TillSale) => {
    setPrinting({ ...record });
  }, []);

  let screen: React.ReactNode;
  if (phase === "loading") {
    screen = (
      <Centered>
        <Loader2 className="size-6 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">Открываем кассу…</p>
      </Centered>
    );
  } else if (phase === "broken") {
    screen = (
      <Centered>
        <p className="max-w-md text-center text-sm text-muted-foreground">
          Браузер не даёт кассе хранить данные. Откройте кассу в обычном окне Chrome или Edge (не в режиме инкогнито).
        </p>
      </Centered>
    );
  } else if (phase === "bind") {
    screen = <BindScreen onBound={bound} pending={sales.filter((entry) => entry.state === "pending").length + returns.filter((entry) => entry.state === "pending").length} />;
  } else if (phase === "nodata") {
    screen = (
      <Centered>
        <WifiOff className="size-7 text-amber-600" />
        <p className="max-w-md text-center text-sm text-muted-foreground">Касса ещё не загрузила товары. Подключите интернет — это нужно один раз.</p>
        <Button
          onClick={() =>
            void sync().then(() => {
              if (dataRef.current) setPhase(cashierRef.current ? "sell" : "login");
            })
          }
        >
          Проверить связь
        </Button>
      </Centered>
    );
  } else if (phase === "login" || !cashier || !data || !device) {
    screen = data ? (
      <LoginScreen data={data} net={net} onLogin={login} onRebind={rebind} install={install ? () => void install.prompt().then(() => setInstall(null)) : null} />
    ) : (
      <Centered>
        <Loader2 className="size-6 animate-spin text-primary" />
      </Centered>
    );
  } else {
    screen = (
      <SaleScreen
        till={{
          data,
          cashier,
          token: device.token,
          sales,
          returns,
          parked,
          net,
          unbound,
          completeSale,
          sync,
          retrySale,
          addReturn,
          retryReturn,
          park,
          unpark,
          setShift,
          print,
          logout,
          rebind,
          saveCart,
          initialCart,
        }}
      />
    );
  }

  return (
    <>
      {screen}
      {printing && data ? <PrintArea record={printing} data={data} /> : null}
    </>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 p-6">{children}</div>;
}
