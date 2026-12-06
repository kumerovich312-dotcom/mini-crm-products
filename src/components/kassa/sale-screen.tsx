"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  List,
  LogOut,
  Minus,
  MonitorSmartphone,
  Pause,
  Plus,
  RefreshCw,
  ScanBarcode,
  Search,
  ShoppingBasket,
  Trash2,
  Undo2,
  WifiOff,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { PosProduct, PosVariant } from "@/modules/pos/types";

import { CatalogPanel, useCatalogView, ViewSwitch } from "./catalog-panel";
import { CustomerBox } from "./customer-box";
import { useCustomerDisplay, type DisplayPay, type DisplayState } from "./display-link";
import { DoneDialog } from "./done-dialog";
import {
  cartTotals,
  findByCode,
  fmt,
  freeAt,
  freeElsewhere,
  initialsOf,
  lineAmount,
  lineGross,
  money2,
  parseSum,
  plural,
  qty,
  receiptText,
  searchProducts,
  tillMethods,
  timeText,
} from "./logic";
import { ParkedDialog } from "./parked-dialog";
import { PayDialog, PayKindButtons, type PayKind, type PayResult } from "./pay-dialog";
import { PriceDialog } from "./price-dialog";
import { ReturnDialog } from "./return-dialog";
import { ShiftDialog, ShiftScreen } from "./shift-screen";
import { newId, type CartLine, type TillCustomerChoice, type TillSale } from "./store";
import type { Till } from "./till-app";

export function SaleScreen({ till }: { till: Till }) {
  const { data, cashier, net, sales, saveCart } = till;
  const point = data.register.warehouseId;
  const [lines, setLines] = useState<CartLine[]>(() => till.initialCart?.lines ?? []);
  const [customer, setCustomer] = useState<TillCustomerChoice>(() => till.initialCart?.customer ?? { kind: "retail" });
  const [receiptDiscount, setReceiptDiscount] = useState(() => till.initialCart?.receiptDiscount ?? 0);
  const methods = useMemo(() => tillMethods(data.methods), [data.methods]);
  const [payKind, setPayKind] = useState<PayKind>(() => (methods.cash ? "cash" : "card"));
  const [catalogView, setCatalogView] = useCatalogView();
  const [payOpen, setPayOpen] = useState(false);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [view, setView] = useState<"sale" | "shift">("sale");
  const [returnFor, setReturnFor] = useState<string | null>(null);
  const [parkedOpen, setParkedOpen] = useState(false);
  /** «Сколько взять за услугу?»: for a new line (product and variant) or for a line already in the receipt. */
  const [priceAsk, setPriceAsk] = useState<{ name: string; start: number; product?: PosProduct; variant?: PosVariant; lineKey?: string } | null>(null);
  const [shiftAction, setShiftAction] = useState<"open" | "close" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [payStage, setPayStage] = useState<DisplayPay | null>(null);
  const [lastLine, setLastLine] = useState<{ key: string | null; fresh: boolean }>({ key: null, fresh: false });
  const searchRef = useRef<HTMLInputElement>(null);
  // The stacked page (a phone) shows a bar with the total while the receipt itself is out of sight.
  const receiptRef = useRef<HTMLElement>(null);
  const [receiptInView, setReceiptInView] = useState(true);
  useEffect(() => {
    const node = receiptRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setReceiptInView(entry.isIntersecting), { rootMargin: "0px 0px -96px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [view]);

  const totals = useMemo(() => cartTotals(lines, receiptDiscount), [lines, receiptDiscount]);
  const cart = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line.variantId, (map.get(line.variantId) ?? 0) + line.quantity);
    return map;
  }, [lines]);
  const pending = sales.filter((entry) => entry.state === "pending").length + till.returns.filter((entry) => entry.state === "pending").length;
  const failed = sales.filter((entry) => entry.state === "error").length + till.returns.filter((entry) => entry.state === "error").length;
  const tooMuchDiscount = totals.discountPercent > data.maxDiscountPercent + 1e-9 && !cashier.rights.discount;
  const shiftBlocked = data.shift.required && !data.shift.open && net.online;
  const done = doneId ? (sales.find((entry) => entry.id === doneId) ?? null) : null;

  useEffect(() => {
    saveCart({ customer, lines, receiptDiscount });
  }, [customer, lines, receiptDiscount, saveCart]);

  // The customer display keeps in sight the line the seller has just added or raised.
  const seenLines = useRef(new Map(lines.map((line) => [line.key, line.quantity])));
  useEffect(() => {
    const before = seenLines.current;
    const added = lines.filter((line) => !before.has(line.key));
    const raised = lines.filter((line) => (before.get(line.key) ?? line.quantity) < line.quantity);
    seenLines.current = new Map(lines.map((line) => [line.key, line.quantity]));
    const touched = added.at(-1) ?? raised.at(-1);
    // A parked receipt brought back adds all its lines at once: none of them is «new» for the buyer.
    if (touched) setLastLine({ key: touched.key, fresh: added.length === 1 });
    else setLastLine((current) => (current.key && !lines.some((line) => line.key === current.key) ? { key: null, fresh: false } : current));
  }, [lines]);

  const displayState = useMemo<DisplayState>(() => {
    let doneState: DisplayState["done"] = null;
    if (done) {
      const places = new Set(done.sale.payments.map((payment) => data.methods.find((method) => method.id === payment.methodId)?.place ?? "cashless"));
      const cashPaid = places.has("cash");
      const cardPaid = places.has("cashless");
      doneState = {
        number: done.serverNumber ?? done.numberText,
        total: done.total,
        paid: money2(done.sale.payments.reduce((sum, payment) => sum + payment.amount, 0)),
        how: cashPaid && cardPaid ? "Наличные и безналичная оплата" : cashPaid ? "Наличные" : cardPaid ? "Безналичная оплата" : "В долг",
        change: done.change,
      };
    }
    return {
      shop: {
        name: data.company.name,
        logo: data.company.logo ?? null,
        register: data.register.name,
        address: data.register.pointAddress,
        phone: data.register.pointPhone,
        seller: cashier.name.trim().split(/\s+/)[0] ?? "",
        unit: data.company.unit,
        qr: data.display?.qr ?? null,
      },
      lines: lines.map((line) => ({
        key: line.key,
        name: line.name,
        label: line.label,
        price: line.price,
        quantity: line.quantity,
        amount: lineAmount(line),
        discountPercent: line.discount > 0 ? Math.round((line.discount / lineGross(line)) * 100) : 0,
      })),
      lastKey: lastLine.key,
      lastFresh: lastLine.fresh,
      totals: { gross: totals.gross, discount: totals.discount, total: totals.total, pieces: totals.pieces },
      pay: payOpen ? payStage : null,
      done: doneState,
    };
  }, [cashier.name, data, done, lastLine, lines, payOpen, payStage, totals]);
  const display = useCustomerDisplay(displayState);
  const displayAsked = useRef(0);

  const openDisplay = async () => {
    // Opening again reloads the window and takes it out of full screen: once by mistake is enough to warn.
    if (display.connected && Date.now() - displayAsked.current > 6000) {
      displayAsked.current = Date.now();
      return setNotice("Экран покупателя уже открыт. Нажмите ещё раз, если окно нужно открыть заново.");
    }
    displayAsked.current = 0;
    const result = await display.open();
    setNotice(
      result === "blocked"
        ? "Браузер не дал открыть окно. Нажмите «Экран покупателя» ещё раз или разрешите всплывающие окна для этого сайта."
        : result === "placed"
          ? "Экран покупателя открыт на втором экране. Нажмите на него — развернётся на весь экран."
          : "Экран покупателя открыт в отдельном окне. Перенесите его на второй экран и нажмите на него — развернётся на весь экран.",
    );
  };

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const focusSearch = useCallback(() => window.setTimeout(() => searchRef.current?.focus(), 0), []);

  const addLine = useCallback(
    (product: PosProduct, variant: PosVariant, price: number) => {
      setLines((current) => {
        const existing = current.find((line) => line.variantId === variant.id && line.price === price);
        if (existing) return current.map((line) => (line === existing ? { ...line, quantity: line.quantity + 1 } : line));
        return [
          ...current,
          {
            key: newId(),
            variantId: variant.id,
            productId: product.id,
            name: product.name,
            label: variant.label,
            sku: variant.sku,
            image: product.image,
            price,
            quantity: 1,
            discount: 0,
            ...(product.service ? { service: true } : {}),
            ...(product.priceAtSale ? { priceAtSale: true } : {}),
          },
        ];
      });
      focusSearch();
    },
    [focusSearch],
  );

  /** A service whose price is typed at the sale asks for it first. */
  const addVariant = useCallback(
    (product: PosProduct, variant: PosVariant) => {
      if (product.priceAtSale) return setPriceAsk({ name: product.name, start: variant.price, product, variant });
      addLine(product, variant, variant.price);
    },
    [addLine],
  );

  const askLinePrice = (line: CartLine) => setPriceAsk({ name: line.name, start: line.price, lineKey: line.key });
  const setLinePrice = (key: string, price: number) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, price, discount: Math.min(line.discount, money2(price * line.quantity)) } : line)));

  const setQuantity = (key: string, quantity: number) => {
    setLines((current) =>
      current.map((line) => {
        if (line.key !== key) return line;
        const next = Math.max(0.001, Math.round(quantity * 1000) / 1000);
        return { ...line, quantity: next, discount: Math.min(line.discount, money2(line.price * next)) };
      }),
    );
  };

  const setLineDiscount = (key: string, discount: number) => setLines((current) => current.map((line) => (line.key === key ? { ...line, discount } : line)));
  const removeLine = (key: string) => setLines((current) => current.filter((line) => line.key !== key));

  const clearSale = useCallback(() => {
    setLines([]);
    setCustomer({ kind: "retail" });
    setReceiptDiscount(0);
    // Each new receipt starts from cash, the usual way to pay.
    setPayKind(methods.cash ? "cash" : "card");
    focusSearch();
  }, [focusSearch, methods.cash]);

  const openPay = useCallback(() => {
    if (lines.length === 0 || tooMuchDiscount || shiftBlocked) return;
    setPayOpen(true);
  }, [lines.length, shiftBlocked, tooMuchDiscount]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "F1") {
        event.preventDefault();
        setView("sale");
        searchRef.current?.focus();
      } else if (event.key === "F2" && view === "sale" && !payOpen && !doneId) {
        event.preventDefault();
        openPay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doneId, openPay, payOpen, view]);

  const pay = async (result: PayResult) => {
    const record = await till.completeSale({ customer, lines, receiptDiscount, payments: result.payments, cashGiven: result.cashGiven });
    setPayOpen(false);
    clearSale();
    setDoneId(record.id);
    if (result.print) till.print(record);
    if (result.whatsapp) openWhatsapp(record);
  };

  const openWhatsapp = (record: TillSale) => {
    if (!record.customerPhone) return;
    const text = encodeURIComponent(receiptText(record, data));
    window.open(`https://wa.me/${record.customerPhone.replace(/\D/g, "")}?text=${text}`, "_blank", "noopener");
  };

  const park = async () => {
    if (lines.length === 0) return;
    await till.park({ id: newId(), parkedAt: new Date().toISOString(), sellerName: cashier.name, customer, lines, receiptDiscount });
    clearSale();
    setNotice("Чек отложен. Вернуть — кнопка «Отложенные».");
  };

  return (
    // The sale fits the screen: the goods and the receipt scroll inside, the pay button stays in sight.
    <div className={cn("flex min-h-dvh flex-col bg-slate-50", view === "sale" && "till:h-dvh till:min-h-0 till:overflow-hidden")}>
      <TopBar
        till={till}
        pending={pending}
        failed={failed}
        view={view}
        onShift={() => setView(view === "shift" ? "sale" : "shift")}
        onReturn={() => setReturnFor("")}
        onParked={() => setParkedOpen(true)}
        display={display.supported ? { connected: display.connected, onOpen: () => void openDisplay() } : null}
      />
      {!net.online ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 md:px-5">
          <WifiOff className="size-4 shrink-0" />
          <span>
            <b>Нет интернета{net.offlineSince ? ` с ${timeText(net.offlineSince)}` : ""}.</b> Продавать можно: товары, цены и остатки — на{" "}
            {net.lastSyncAt ? timeText(net.lastSyncAt) : "момент последнего обмена"}. Чеки и возвраты сохраняются на этом компьютере и уйдут в систему сами.
          </span>
          <span className="flex-1" />
          <Button size="sm" variant="outline" className="h-8 bg-white" onClick={() => void till.sync()} disabled={net.syncing}>
            <RefreshCw className={cn(net.syncing && "animate-spin")} />
            Проверить связь
          </Button>
        </div>
      ) : null}
      {till.unbound ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 md:px-5">
          <AlertTriangle className="size-4 shrink-0" />
          <span>
            <b>Этот компьютер отвязан от кассы в системе.</b> Неотправленные чеки ещё уйдут в течение 3 дней. Чтобы продавать дальше — привяжите кассу заново.
          </span>
          <span className="flex-1" />
          <Button size="sm" variant="outline" className="h-8 bg-white" onClick={() => void till.rebind()}>
            Привязать заново
          </Button>
        </div>
      ) : null}
      {data.shift.required && !data.shift.open ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-900 md:px-5">
          <Clock className="size-4 shrink-0" />
          <span>
            <b>Смена не открыта.</b>{" "}
            {net.online ? "Откройте смену: пересчитайте деньги в ящике — и можно продавать." : "Без интернета смену не открыть — продажи пойдут, смену откроете, когда появится связь."}
          </span>
          <span className="flex-1" />
          {net.online ? (
            <Button size="sm" className="h-8" onClick={() => setShiftAction("open")}>
              Открыть смену
            </Button>
          ) : null}
        </div>
      ) : null}

      {view === "shift" ? (
        <ShiftScreen
          till={till}
          onClose={() => setView("sale")}
          onReturn={(number) => setReturnFor(number)}
          onShiftAction={setShiftAction}
          onWhatsapp={openWhatsapp}
        />
      ) : (
        <div className="grid flex-1 gap-3 p-3 [--receipt:320px] sm:gap-4 sm:p-4 lg:[--receipt:400px] xl:[--receipt:420px] till:min-h-0 till:grid-cols-[minmax(0,1fr)_var(--receipt)]">
          {/* The goods pane is a container: its rows look at its own width (400 px on a tablet, 800 px on a laptop). */}
          <div className="flex min-w-0 flex-col gap-3 [container-type:inline-size] till:min-h-0">
            <div className="flex flex-col gap-2 roomy:flex-row roomy:items-center roomy:gap-3">
              <div className="min-w-0 roomy:flex-1">
                <SearchBox
                  inputRef={searchRef}
                  products={data.products}
                  point={point}
                  points={data.points}
                  onAdd={addVariant}
                  onMissing={(code) => setNotice(`Товар «${code}» не найден. Если его добавили недавно — нажмите «Проверить связь».`)}
                />
              </div>
              <ViewSwitch
                value={catalogView}
                onChange={(next) => {
                  setCatalogView(next);
                  focusSearch();
                }}
              />
            </div>
            {catalogView === "scan" ? (
              <div className="-mx-1 px-1 pb-1 till:min-h-0 till:flex-1 till:overflow-y-auto">
                {/* A narrow pane has no room for the table of six columns: the same lines as a list. */}
                <div className="flex flex-col rounded-2xl border bg-white shadow-sm roomy:hidden">
                  <ReceiptLines
                    lines={lines}
                    point={point}
                    products={data.products}
                    cart={cart}
                    emptyText="Сканируйте товар или найдите его по названию — он появится здесь."
                    onQuantity={setQuantity}
                    onDiscount={setLineDiscount}
                    onPrice={askLinePrice}
                    onRemove={removeLine}
                  />
                  {lines.length > 0 ? (
                    <p className="border-t bg-slate-50 px-4 py-2 text-xs text-muted-foreground">Товар спишется с «{data.register.pointName}», когда покупатель оплатит</p>
                  ) : null}
                </div>
                <div className="hidden roomy:block">
                  <CartTable
                    lines={lines}
                    point={point}
                    pointName={data.register.pointName}
                    products={data.products}
                    onQuantity={setQuantity}
                    onDiscount={setLineDiscount}
                    onPrice={askLinePrice}
                    onRemove={removeLine}
                  />
                </div>
              </div>
            ) : (
              <CatalogPanel view={catalogView} products={data.products} categories={data.categories ?? []} point={point} cart={cart} onAdd={addVariant} />
            )}
          </div>
          <aside ref={receiptRef} className={cn("flex scroll-mt-3 flex-col rounded-2xl border bg-white shadow-soft till:min-h-0", catalogView === "scan" && "till:self-start")}>
            <div className="border-b px-4 pb-3 pt-3.5 [@media(max-height:800px)]:pb-2.5 [@media(max-height:800px)]:pt-2.5">
              <h2 className="mb-2.5 flex items-baseline justify-between text-[15px] font-semibold [@media(max-height:800px)]:mb-2">
                Чек
                <small className="text-xs font-medium text-muted-foreground">
                  {lines.length > 0 ? `${lines.length} ${plural(lines.length, "позиция", "позиции", "позиций")} · ${qty(totals.pieces)} шт` : "пустой"}
                </small>
              </h2>
              <CustomerBox customers={data.customers} value={customer} onChange={setCustomer} retailId={data.retailCustomerId} />
            </div>
            {catalogView !== "scan" ? (
              <ReceiptLines lines={lines} point={point} products={data.products} cart={cart} onQuantity={setQuantity} onDiscount={setLineDiscount} onPrice={askLinePrice} onRemove={removeLine} />
            ) : null}
            {/* On a low screen (a 1366×768 laptop) the lines of the receipt need the room: tighter here. */}
            <div className={cn("space-y-2.5 px-4 pb-3.5 pt-3 [@media(max-height:800px)]:space-y-2 [@media(max-height:800px)]:pb-3 [@media(max-height:800px)]:pt-2.5", catalogView !== "scan" && "border-t")}>
              <div className="space-y-1.5 text-sm">
                <div className={cn("flex justify-between", totals.discount === 0 && "[@media(max-height:800px)]:hidden")}>
                  <span className="text-muted-foreground">Сумма</span>
                  <span className="tabular-nums">{fmt(totals.gross)}</span>
                </div>
                {totals.discount > 0 && totals.discount !== receiptDiscount ? (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Скидки на товары</span>
                    <span className="tabular-nums text-emerald-700">−{fmt(totals.discount - receiptDiscount)}</span>
                  </div>
                ) : null}
                <ReceiptDiscount value={receiptDiscount} base={totals.items} onChange={setReceiptDiscount} />
              </div>
              <div className="flex items-baseline justify-between">
                <span className="font-semibold">К оплате</span>
                <span className="text-[28px] font-bold leading-none tabular-nums">
                  {fmt(totals.total)} <span className="text-sm font-medium text-muted-foreground">{data.company.unit}</span>
                </span>
              </div>
              {tooMuchDiscount ? (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                  Скидка {Math.round(totals.discountPercent)}% — больше {data.maxDiscountPercent}%. Такую скидку даёт только тот, у кого есть право «Большие скидки».
                </p>
              ) : null}
              <PayKindButtons value={payKind} cash={methods.cash} card={methods.card} onChange={setPayKind} />
              <Button className="h-[52px] w-full text-[17px] [@media(max-height:800px)]:h-12" disabled={lines.length === 0 || tooMuchDiscount || shiftBlocked} onClick={openPay}>
                Оплатить {fmt(totals.total)} {data.company.unit}
                <kbd className="rounded border border-white/40 px-1.5 text-[11px] font-semibold">F2</kbd>
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="px-2" disabled={lines.length === 0} onClick={() => void park()}>
                  <Pause />
                  Отложить чек
                </Button>
                <Button
                  variant="outline"
                  className="px-2"
                  disabled={lines.length === 0 && customer.kind === "retail" && receiptDiscount === 0}
                  onClick={() => {
                    if (lines.length === 0 || window.confirm("Очистить чек?")) clearSale();
                  }}
                >
                  <Trash2 />
                  Очистить
                </Button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* The stacked page (a phone): the receipt is under the goods, so its total follows the cashier and leads to it. */}
      {view === "sale" && lines.length > 0 && !receiptInView ? (
        <button
          type="button"
          onClick={() => receiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed inset-x-3 bottom-3 z-30 flex h-14 items-center gap-3 rounded-2xl bg-primary px-4 text-left text-white shadow-lg till:hidden"
        >
          <ShoppingBasket className="size-5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            Чек · {lines.length} {plural(lines.length, "позиция", "позиции", "позиций")}
          </span>
          <b className="whitespace-nowrap text-[17px] tabular-nums">
            {fmt(totals.total)} {data.company.unit}
          </b>
          <ChevronDown className="size-4 shrink-0" />
        </button>
      ) : null}

      {notice ? (
        <div
          className={cn(
            "fixed left-1/2 z-40 w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg",
            lines.length > 0 && !receiptInView ? "bottom-20 till:bottom-5" : "bottom-5",
          )}
        >
          {notice}
        </div>
      ) : null}

      <PayDialog
        open={payOpen}
        total={totals.total}
        pieces={totals.pieces}
        positions={lines.length}
        customer={customer}
        cash={methods.cash}
        card={methods.card}
        kind={payKind}
        onKind={setPayKind}
        onStage={setPayStage}
        unit={data.company.unit}
        onClose={() => {
          setPayOpen(false);
          focusSearch();
        }}
        onPay={pay}
      />
      {done ? (
        <DoneDialog
          record={done}
          data={data}
          onClose={() => {
            setDoneId(null);
            focusSearch();
          }}
          onPrint={() => till.print(done)}
          onWhatsapp={() => openWhatsapp(done)}
        />
      ) : null}
      {returnFor !== null ? <ReturnDialog till={till} initialNumber={returnFor} onClose={() => setReturnFor(null)} /> : null}
      {priceAsk ? (
        <PriceDialog
          name={priceAsk.name}
          start={priceAsk.start}
          unit={data.company.unit}
          onClose={() => {
            setPriceAsk(null);
            focusSearch();
          }}
          onDone={(price) => {
            if (priceAsk.lineKey) setLinePrice(priceAsk.lineKey, price);
            else if (priceAsk.product && priceAsk.variant) addLine(priceAsk.product, priceAsk.variant, price);
            setPriceAsk(null);
            focusSearch();
          }}
        />
      ) : null}
      <ParkedDialog
        open={parkedOpen}
        parked={till.parked}
        unit={data.company.unit}
        onClose={() => setParkedOpen(false)}
        onRestore={async (cart) => {
          if (lines.length > 0) {
            await till.park({ id: newId(), parkedAt: new Date().toISOString(), sellerName: cashier.name, customer, lines, receiptDiscount });
          }
          setLines(cart.lines);
          setCustomer(cart.customer);
          setReceiptDiscount(cart.receiptDiscount);
          await till.unpark(cart.id);
          setParkedOpen(false);
          setView("sale");
        }}
        onDelete={(id) => void till.unpark(id)}
      />
      {shiftAction ? <ShiftDialog till={till} action={shiftAction} onClose={() => setShiftAction(null)} /> : null}
    </div>
  );
}

function TopBar({
  till,
  pending,
  failed,
  view,
  onShift,
  onReturn,
  onParked,
  display,
}: {
  till: Till;
  pending: number;
  failed: number;
  view: "sale" | "shift";
  onShift: () => void;
  onReturn: () => void;
  onParked: () => void;
  /** The customer display: a second window of the till; null — this browser cannot link two windows. */
  display: { connected: boolean; onOpen: () => void } | null;
}) {
  const { data, net, cashier } = till;
  return (
    <header className="z-30 flex flex-wrap items-center gap-x-2.5 gap-y-2 border-b bg-white px-3 py-2 md:sticky md:top-0 md:gap-x-3 md:px-5 md:py-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary font-bold text-white">С</span>
      <div className="min-w-0 max-lg:flex-1">
        <b className="block truncate text-[15px]">Касса · {data.register.pointName}</b>
        <small className="block truncate text-xs text-muted-foreground">
          {data.register.name} · чеки {data.register.code}
        </small>
      </div>
      <button
        type="button"
        onClick={() => void till.sync()}
        title="Обменяться с системой сейчас"
        className={cn(
          "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold md:px-3",
          net.online ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800",
        )}
      >
        <span className={cn("size-2 rounded-full", net.online ? "bg-emerald-500" : "bg-amber-500", net.syncing && "animate-pulse")} />
        {/* The bar is tight below 1280 px: the state and what waits to be sent, without the time of the exchange. */}
        <span className="xl:hidden">{net.online ? (pending > 0 ? `Отправляем ${pending}` : "Онлайн") : `Нет связи${pending > 0 ? ` · ${pending}` : ""}`}</span>
        <span className="max-xl:hidden">
          {net.online
            ? `Онлайн${net.lastSyncAt ? ` · обмен ${timeText(net.lastSyncAt)}` : ""}${pending > 0 ? ` · отправляем ${pending}` : ""}`
            : `Нет связи${pending > 0 ? ` · не отправлено ${pending}` : ""}`}
        </span>
      </button>
      {failed > 0 ? (
        <button type="button" onClick={onShift} className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 max-lg:order-1">
          Не приняты системой: {failed} — открыть
        </button>
      ) : null}
      {net.problem ? <span className="text-xs text-red-600 max-lg:order-1 max-lg:w-full">{net.problem}</span> : null}
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground max-xl:hidden">
        <Clock className="size-3.5" />
        {data.shift.open ? `Смена с ${timeText(data.shift.open.openedAt)}` : data.shift.required ? "Смена закрыта" : "Без смен"}
      </span>
      <span className="flex-1 max-lg:hidden" />
      {/* Below 1024 px the buttons take a row of their own, at equal width; from 1024 px they sit in the bar. */}
      <div className="flex gap-2 max-lg:order-2 max-lg:w-full max-lg:[&>button]:flex-1 max-lg:[&>button]:px-2 max-sm:[&>button>svg]:hidden lg:contents">
        {display ? (
          <Button
            variant="outline"
            size="sm"
            className="max-md:hidden"
            onClick={display.onOpen}
            aria-label="Экран покупателя"
            title={display.connected ? "Экран покупателя открыт: покупатель видит чек и сумму" : "Открыть экран покупателя во втором окне"}
          >
            <MonitorSmartphone />
            {/* The bar is tight on a 1366 px laptop: the short name there. */}
            <span className="max-2xl:hidden">Экран покупателя</span>
            <span className="2xl:hidden">Экран</span>
            <span className={cn("size-2 rounded-full", display.connected ? "bg-emerald-500" : "bg-slate-300")} />
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={onParked}>
          <Pause />
          Отложенные
          {till.parked.length > 0 ? (
            <span className="inline-flex size-5 items-center justify-center rounded-full bg-amber-100 text-[11px] font-bold text-amber-800">{till.parked.length}</span>
          ) : null}
        </Button>
        <Button variant="outline" size="sm" onClick={onReturn} disabled={!cashier.rights.return} title={cashier.rights.return ? undefined : "Возвраты вам не разрешены"}>
          <Undo2 />
          Возврат
        </Button>
        <Button variant={view === "shift" ? "default" : "outline"} size="sm" onClick={onShift}>
          <List />
          Смена и чеки
        </Button>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Продавец: ${cashier.name}`} className="inline-flex shrink-0 items-center gap-2 rounded-full border px-2 py-1 pr-2.5 text-sm font-medium hover:bg-slate-50 min-[1400px]:pr-3">
            <span className="flex size-7 items-center justify-center rounded-full bg-violet-500 text-[11px] font-bold text-white">{initialsOf(cashier.name)}</span>
            <span className="max-w-[160px] truncate max-[1399px]:hidden">{cashier.name}</span>
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* The name is not in the bar below 1400 px: it heads the menu there. */}
          <p className="max-w-[240px] truncate px-2 py-1.5 text-xs font-medium text-muted-foreground min-[1400px]:hidden">{cashier.name}</p>
          {display ? (
            // The bar has no room for this button on a phone.
            <DropdownMenuItem className="md:hidden" onSelect={display.onOpen}>
              <MonitorSmartphone />
              Экран покупателя
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => void till.sync()}>
            <RefreshCw />
            Обновить товары и цены
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void till.logout()}>
            <LogOut />
            Сменить продавца
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

type Option = { product: PosProduct; variant: PosVariant };

const touchScreen = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

function SearchBox({
  inputRef,
  products,
  point,
  points,
  onAdd,
  onMissing,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  products: PosProduct[];
  point: string;
  points: Array<{ id: string; name: string }>;
  onAdd: (product: PosProduct, variant: PosVariant) => void;
  onMissing: (code: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // A touch screen: the field keeps the focus for the barcode scanner, but the on-screen keyboard must not jump
  // out after every tap on a product. It opens when the cashier taps the field itself.
  const [quiet, setQuiet] = useState(touchScreen);
  const leaving = useRef(false);
  const wakeKeyboard = (event: React.MouseEvent<HTMLInputElement>) => {
    if (!quiet) return;
    setQuiet(false);
    // The field is in focus already, silently. Leave and come back inside this tap: a browser shows the keyboard
    // for a focus the user asked for. A touch that became a scroll never gets here, and the focus stays.
    const field = event.currentTarget;
    field.removeAttribute("inputmode");
    leaving.current = true;
    field.blur();
    field.focus();
  };
  const onBlur = () => {
    if (leaving.current) leaving.current = false;
    else setQuiet(touchScreen());
  };
  const hits = useMemo(() => searchProducts(products, query), [products, query]);
  const options = useMemo<Option[]>(() => hits.flatMap((hit) => hit.variants.map((variant) => ({ product: hit.product, variant }))), [hits]);

  useEffect(() => {
    // Start on the variant the words point to («nike 42» → size 42).
    const marked = options.findIndex((option) => hits.some((hit) => hit.variants.some((variant) => variant.id === option.variant.id && variant.match)));
    setActive(marked >= 0 ? marked : 0);
  }, [hits, options]);

  const choose = (option: Option) => {
    onAdd(option.product, option.variant);
    setQuery("");
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(options.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const code = findByCode(products, query);
      if (code) return choose(code);
      const option = options[active];
      if (option) return choose(option);
      if (query.trim()) {
        onMissing(query.trim());
        setQuery("");
      }
    }
  };

  const pointName = (id: string) => points.find((entry) => entry.id === id)?.name ?? "другая точка";

  return (
    <div className="relative">
      <div className="flex h-14 items-center gap-2.5 rounded-2xl border-2 border-primary/40 bg-white px-3 shadow-sm focus-within:border-primary sm:gap-3 sm:px-4">
        {query ? <Search className="size-5 shrink-0 text-primary" /> : <ScanBarcode className="size-5 shrink-0 text-primary" />}
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          autoFocus
          inputMode={quiet ? "none" : undefined}
          onClick={wakeKeyboard}
          onBlur={onBlur}
          placeholder="Штрих-код, название или артикул"
          className="h-full min-w-0 flex-1 text-ellipsis bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        <kbd className="rounded border px-1.5 text-[11px] font-semibold text-muted-foreground max-md:hidden">{query ? "Esc" : "F1"}</kbd>
      </div>
      {query.trim() ? (
        <div className="absolute inset-x-0 top-16 z-20 max-h-[65vh] overflow-y-auto rounded-2xl border bg-white shadow-xl">
          {hits.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">Ничего не нашлось. Проверьте название или штрих-код.</p>
          ) : (
            hits.map((hit) => {
              const single = hit.variants.length === 1;
              const first = hit.variants[0];
              const prices = [...new Set(hit.variants.map((variant) => variant.price))];
              return (
                <div
                  key={hit.product.id}
                  className={cn(
                    "flex gap-3 border-b px-4 py-3 last:border-b-0",
                    single && options[active]?.variant.id === first.id && "bg-blue-50/70",
                    single && "cursor-pointer hover:bg-slate-50",
                  )}
                  onClick={single ? () => choose({ product: hit.product, variant: first }) : undefined}
                >
                  <Thumb image={hit.product.image} />
                  <div className="min-w-0 flex-1">
                    <b className="block truncate text-[15px] font-medium">{hit.product.name}</b>
                    <small className="text-xs text-muted-foreground">
                      {single && first.label ? `${first.label} · ` : ""}
                      {single ? first.sku : hit.product.sku}
                      {hit.product.service ? <span className="font-medium text-violet-700"> · услуга</span> : single ? <StockNote variant={first} point={point} pointName={pointName} /> : null}
                    </small>
                    {!single ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {hit.variants.map((variant) => {
                          const here = freeAt(variant, point);
                          const elsewhere = freeElsewhere(variant, point);
                          const isActive = options[active]?.variant.id === variant.id;
                          return (
                            <button
                              key={variant.id}
                              type="button"
                              title={`${variant.label} · ${variant.sku}`}
                              onClick={() => choose({ product: hit.product, variant })}
                              className={cn(
                                "flex min-w-11 flex-col items-center rounded-lg border px-2 py-1 leading-tight",
                                here <= 0 && "border-dashed",
                                isActive ? "border-primary bg-blue-50 ring-1 ring-primary" : "hover:bg-slate-50",
                              )}
                            >
                              <b className={cn("text-sm", here <= 0 && "text-slate-400")}>{variant.label || variant.sku}</b>
                              <small className={cn("text-[10px]", here > 0 ? "text-muted-foreground" : elsewhere > 0 ? "font-semibold text-amber-700" : "text-red-500")}>
                                {here > 0 ? `${qty(here)} шт` : elsewhere > 0 ? `склад ${qty(elsewhere)}` : "нет"}
                              </small>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                  {hit.product.priceAtSale ? (
                    <span className="self-center whitespace-nowrap text-xs font-medium text-muted-foreground">цена при продаже</span>
                  ) : (
                    <b className="self-center whitespace-nowrap tabular-nums">
                      {prices.length === 1 ? fmt(prices[0]) : `${fmt(Math.min(...prices))}–${fmt(Math.max(...prices))}`}
                    </b>
                  )}
                </div>
              );
            })
          )}
          <div className="sticky bottom-0 flex items-center gap-4 border-t bg-slate-50 px-4 py-2 text-xs text-muted-foreground">
            <span>↑ ↓ выбрать</span>
            <span>Enter — в чек</span>
            <span>Пунктиром — здесь нет, есть на другой точке</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** «услуга» before the details of a receipt line. */
function ServiceTag() {
  return <span className="mr-1.5 rounded bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700">услуга</span>;
}

function StockNote({ variant, point, pointName }: { variant: PosVariant; point: string; pointName: (id: string) => string }) {
  const here = freeAt(variant, point);
  if (here > 0) return <span> · на точке {qty(here)} шт</span>;
  const other = Object.entries(variant.stock).find(([id, value]) => id !== point && value > 0);
  return other ? (
    <span className="font-medium text-amber-700">
      {" "}
      · здесь нет, есть: {pointName(other[0])} {qty(other[1])}
    </span>
  ) : (
    <span className="font-medium text-red-600"> · нет в наличии</span>
  );
}

function Thumb({ image }: { image: string | null }) {
  return image ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={image} alt="" className="size-11 shrink-0 rounded-lg border object-cover" />
  ) : (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-lg border bg-slate-50 text-slate-300">
      <ScanBarcode className="size-4" />
    </span>
  );
}

function CartTable({
  lines,
  point,
  pointName,
  products,
  onQuantity,
  onDiscount,
  onPrice,
  onRemove,
}: {
  lines: CartLine[];
  point: string;
  pointName: string;
  products: PosProduct[];
  onQuantity: (key: string, quantity: number) => void;
  onDiscount: (key: string, discount: number) => void;
  /** A line whose price the cashier typed: type it again. */
  onPrice: (line: CartLine) => void;
  onRemove: (key: string) => void;
}) {
  const variants = useMemo(() => new Map(products.flatMap((product) => product.variants.map((variant) => [variant.id, variant] as const))), [products]);
  const inCart = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line.variantId, (map.get(line.variantId) ?? 0) + line.quantity);
    return map;
  }, [lines]);
  const pieces = lines.reduce((sum, line) => sum + line.quantity, 0);

  if (lines.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed bg-white px-6 py-16 text-center">
        <ScanBarcode className="size-8 text-slate-300" />
        <p className="font-medium">Чек пустой</p>
        <p className="text-sm text-muted-foreground">Сканируйте товар или найдите его по названию — он появится здесь.</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <th className="px-4 py-2.5">Товар</th>
            <th className="px-2 py-2.5">Кол-во</th>
            <th className="px-2 py-2.5 text-right">Цена</th>
            <th className="px-2 py-2.5 text-right">Скидка</th>
            <th className="px-2 py-2.5 text-right">Сумма</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const variant = variants.get(line.variantId);
            // A service has no stock behind it: nothing to warn about.
            const left = variant && !line.service ? freeAt(variant, point) - (inCart.get(line.variantId) ?? 0) : null;
            return (
              <tr key={line.key} className="border-b last:border-b-0">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <Thumb image={line.image} />
                    <div className="min-w-0">
                      <b className="block truncate font-medium">{line.name}</b>
                      <small className="text-xs text-muted-foreground">
                        {line.service ? <ServiceTag /> : null}
                        {line.label ? `${line.label} · ` : ""}
                        {line.sku}
                      </small>
                    </div>
                  </div>
                </td>
                <td className="px-2 py-3">
                  <div className="inline-flex h-9 items-center rounded-lg border">
                    <button type="button" aria-label="Меньше" className="px-2 text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={line.quantity <= 1} onClick={() => onQuantity(line.key, line.quantity - 1)}>
                      <Minus className="size-3.5" />
                    </button>
                    <QuantityInput value={line.quantity} onChange={(value) => onQuantity(line.key, value)} />
                    <button type="button" aria-label="Больше" className="px-2 text-muted-foreground hover:text-foreground" onClick={() => onQuantity(line.key, line.quantity + 1)}>
                      <Plus className="size-3.5" />
                    </button>
                  </div>
                  {left !== null ? (
                    <small className={cn("mt-1 block text-[11px]", left > 0 ? "text-muted-foreground" : left === 0 ? "font-medium text-amber-700" : "font-semibold text-red-600")}>
                      {left > 0 ? `на точке ещё ${qty(left)}` : left === 0 ? "последняя на точке" : `на точке не хватает ${qty(-left)}`}
                    </small>
                  ) : null}
                </td>
                <td className="px-2 py-3 text-right tabular-nums">
                  {line.priceAtSale ? (
                    <button type="button" title="Изменить цену услуги" className="rounded border-b border-dashed border-primary/60 text-primary hover:bg-blue-50" onClick={() => onPrice(line)}>
                      {fmt(line.price)}
                    </button>
                  ) : (
                    fmt(line.price)
                  )}
                </td>
                <td className="px-2 py-3 text-right">
                  <DiscountCell line={line} onChange={(value) => onDiscount(line.key, value)} />
                </td>
                <td className="px-2 py-3 text-right font-semibold tabular-nums">{fmt(lineAmount(line))}</td>
                <td className="pr-3 text-right">
                  <button type="button" aria-label="Убрать из чека" className="rounded p-1 text-slate-300 hover:bg-red-50 hover:text-red-600" onClick={() => onRemove(line.key)}>
                    <X className="size-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-wrap justify-between gap-2 border-t bg-slate-50 px-4 py-2.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {lines.length} поз. · {qty(pieces)} шт
        </span>
        <span>Товар спишется с «{pointName}», когда покупатель оплатит</span>
      </div>
    </div>
  );
}

/** The receipt next to the catalog: short lines, the newest in sight. */
function ReceiptLines({
  lines,
  point,
  products,
  cart,
  emptyText = "Нажмите на товар слева или сканируйте штрих-код.",
  onQuantity,
  onDiscount,
  onPrice,
  onRemove,
}: {
  lines: CartLine[];
  point: string;
  products: PosProduct[];
  cart: Map<string, number>;
  /** What to do while the receipt is empty: the catalog is not always next to it. */
  emptyText?: string;
  onQuantity: (key: string, quantity: number) => void;
  onDiscount: (key: string, discount: number) => void;
  onPrice: (line: CartLine) => void;
  onRemove: (key: string) => void;
}) {
  const variants = useMemo(() => new Map(products.flatMap((product) => product.variants.map((variant) => [variant.id, variant] as const))), [products]);
  const listRef = useRef<HTMLDivElement>(null);
  const seen = useRef(lines.length);

  useEffect(() => {
    if (lines.length > seen.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
    seen.current = lines.length;
  }, [lines.length]);

  if (lines.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
        <ShoppingBasket className="size-8 text-slate-300" />
        <p className="font-medium">Чек пустой</p>
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      </div>
    );
  }

  return (
    <div ref={listRef} className="max-h-[50vh] min-h-[120px] flex-1 overflow-y-auto px-4 py-1 till:max-h-none">
      {lines.map((line) => {
        const variant = variants.get(line.variantId);
        const left = variant && !line.service ? freeAt(variant, point) - (cart.get(line.variantId) ?? 0) : null;
        return (
          <div key={line.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-b py-2.5 last:border-b-0 [@media(max-height:800px)]:gap-y-1 [@media(max-height:800px)]:py-2">
            <div className="min-w-0">
              <b className="block truncate text-sm font-medium">{line.name}</b>
              <small className="text-xs text-muted-foreground">
                {line.service ? <ServiceTag /> : null}
                {line.label ? `${line.label} · ` : ""}
                {fmt(line.price)} × {qty(line.quantity)}
              </small>
            </div>
            <div className="text-right">
              <b className="block whitespace-nowrap tabular-nums">{fmt(lineAmount(line))}</b>
              {line.discount > 0 ? <small className="text-[11px] font-medium tabular-nums text-emerald-700">−{fmt(line.discount)}</small> : null}
            </div>
            <div className="col-span-2 flex items-center gap-2.5">
              <div className="inline-flex h-8 items-center rounded-lg border">
                <button type="button" aria-label="Меньше" className="flex h-full w-8 items-center justify-center text-slate-600 hover:text-foreground disabled:opacity-30" disabled={line.quantity <= 1} onClick={() => onQuantity(line.key, line.quantity - 1)}>
                  <Minus className="size-3.5" />
                </button>
                <QuantityInput value={line.quantity} onChange={(value) => onQuantity(line.key, value)} />
                <button type="button" aria-label="Больше" className="flex h-full w-8 items-center justify-center text-slate-600 hover:text-foreground" onClick={() => onQuantity(line.key, line.quantity + 1)}>
                  <Plus className="size-3.5" />
                </button>
              </div>
              <LineDiscount line={line} onChange={(value) => onDiscount(line.key, value)} />
              {line.priceAtSale ? (
                <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => onPrice(line)}>
                  цена
                </button>
              ) : null}
              {left !== null && left <= 0 ? (
                <small className={cn("truncate text-[11px]", left === 0 ? "font-medium text-amber-700" : "font-semibold text-red-600")}>
                  {left === 0 ? "последняя на точке" : `на точке не хватает ${qty(-left)}`}
                </small>
              ) : null}
              <button type="button" aria-label="Убрать из чека" className="ml-auto rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => onRemove(line.key)}>
                <X className="size-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** «скидка» under a receipt line: a sum or a percent of the line. */
function LineDiscount({ line, onChange }: { line: CartLine; onChange: (value: number) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const gross = lineGross(line);
  if (editing) {
    return (
      <input
        autoFocus
        value={text}
        placeholder="0 или 10%"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          const value = readDiscount(text, gross);
          if (value !== null) onChange(value);
          setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
          if (event.key === "Escape") setEditing(false);
        }}
        className="h-8 w-24 rounded-md border px-2 text-sm outline-none focus:border-primary"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setText(line.discount > 0 ? String(line.discount) : "");
        setEditing(true);
      }}
      className="whitespace-nowrap text-xs font-medium text-primary hover:underline"
      title="Скидка на товар: сумма или процент"
    >
      {line.discount > 0 ? `скидка ${Math.round((line.discount / gross) * 100)}%` : "скидка"}
    </button>
  );
}

function QuantityInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(qty(value));
  useEffect(() => setText(qty(value)), [value]);
  return (
    <input
      value={text}
      inputMode="decimal"
      aria-label="Количество"
      onChange={(event) => setText(event.target.value.replace(/[^\d.,]/g, ""))}
      onBlur={() => {
        const number = Number(text.replace(",", "."));
        if (Number.isFinite(number) && number > 0) onChange(number);
        else setText(qty(value));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
      }}
      className="h-full w-10 bg-transparent text-center font-semibold tabular-nums outline-none"
    />
  );
}

/** «120» — money, «10%» — percent of the line. */
function readDiscount(text: string, base: number): number | null {
  const clean = text.trim().replace(/\s/g, "");
  if (!clean) return 0;
  const percent = /%$/.test(clean);
  const number = parseSum(clean.replace("%", ""));
  if (!Number.isFinite(number)) return null;
  const value = percent ? money2((base * number) / 100) : number;
  return value > base ? null : value;
}

function DiscountCell({ line, onChange }: { line: CartLine; onChange: (value: number) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const gross = lineGross(line);
  if (editing) {
    return (
      <input
        autoFocus
        value={text}
        placeholder="0 или 10%"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          const value = readDiscount(text, gross);
          if (value !== null) onChange(value);
          setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") (event.target as HTMLInputElement).blur();
          if (event.key === "Escape") setEditing(false);
        }}
        className="h-8 w-24 rounded-md border px-2 text-right text-sm outline-none focus:border-primary"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setText(line.discount > 0 ? String(line.discount) : "");
        setEditing(true);
      }}
      className="rounded px-1.5 py-0.5 text-right hover:bg-slate-100"
      title="Скидка на товар: сумма или процент"
    >
      {line.discount > 0 ? (
        <>
          <span className="block font-medium tabular-nums text-emerald-700">−{fmt(line.discount)}</span>
          <small className="text-[10px] text-muted-foreground">{Math.round((line.discount / gross) * 100)}%</small>
        </>
      ) : (
        <span className="text-slate-300">—</span>
      )}
    </button>
  );
}

function ReceiptDiscount({ value, base, onChange }: { value: number; base: number; onChange: (value: number) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">
        Скидка на чек{" "}
        {!editing ? (
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => {
              setText(value > 0 ? String(value) : "");
              setEditing(true);
            }}
          >
            {value > 0 ? "изменить" : "+ добавить"}
          </button>
        ) : null}
      </span>
      {editing ? (
        <input
          autoFocus
          value={text}
          placeholder="сумма или 5%"
          onChange={(event) => setText(event.target.value)}
          onBlur={() => {
            const next = readDiscount(text, base);
            if (next !== null) onChange(next);
            setEditing(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            if (event.key === "Escape") setEditing(false);
          }}
          className="h-8 w-28 rounded-md border px-2 text-right text-sm outline-none focus:border-primary"
        />
      ) : (
        <span className={cn("tabular-nums", value > 0 ? "text-emerald-700" : "text-slate-300")}>{value > 0 ? `−${fmt(value)}` : "—"}</span>
      )}
    </div>
  );
}
