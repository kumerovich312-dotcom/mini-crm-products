"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Info, Loader2, Plus, Search, Trash2, UserPlus, X } from "lucide-react";

import { Field, money, typedSum } from "@/components/money/money-parts";
import { Avatar, ChannelIcon, quantityText } from "@/components/orders/order-parts";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { findCustomers } from "@/modules/customers/customers.actions";
import type { CustomerHit } from "@/modules/customers/types";
import { findOrderGoods, saveOrderAction } from "@/modules/orders/orders.actions";
import {
  CHANNEL_LABELS,
  DELIVERY_LABELS,
  ONLINE_CHANNELS,
  PAY_TERM_LABELS,
  type Delivery,
  type OnlineChannel,
  type OrderFormData,
  type OrderVariantHit,
  type PayTerm,
} from "@/modules/orders/types";

type Line = Omit<OrderVariantHit, "price"> & { key: string; quantity: string; price: string; discount: string };

const PAY_TERMS: PayTerm[] = ["on_delivery", "now", "debt", "later"];

function num(value: string): number {
  const text = value.replace(/[\s  ]/g, "").replace(",", ".");
  if (!text) return 0;
  const number = Number(text);
  return Number.isFinite(number) ? number : Number.NaN;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

// phoneCols: on a phone the options stand in an even grid of that many columns instead of a ragged wrap.
const SEGMENTED_GRID = { 2: "grid w-full grid-cols-2 sm:inline-flex sm:w-auto sm:flex-wrap", 3: "grid w-full grid-cols-3 sm:inline-flex sm:w-auto sm:flex-wrap" };

function Segmented<T extends string>({
  value,
  options,
  onChange,
  phoneCols,
}: {
  value: T;
  options: Array<{ value: T; label: React.ReactNode }>;
  onChange: (value: T) => void;
  phoneCols?: 2 | 3;
}) {
  return (
    <div className={cn("rounded-lg border bg-slate-50 p-1", phoneCols ? SEGMENTED_GRID[phoneCols] : "inline-flex flex-wrap")}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-sm transition-colors",
            phoneCols && "justify-center whitespace-nowrap px-2 py-1.5 sm:justify-start sm:px-3 sm:py-1",
            value === option.value ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function OrderForm({ data }: { data: OrderFormData }) {
  const router = useRouter();
  const editing = data.order;
  const mainPoint = data.points.find((point) => point.isMain) ?? data.points[0];
  const [channel, setChannel] = useState<OnlineChannel>((editing?.channel as OnlineChannel) ?? "whatsapp");
  const [customer, setCustomer] = useState<CustomerHit | null>(data.customer);
  const [newCustomer, setNewCustomer] = useState<{ name: string; phone: string } | null>(null);
  const [warehouseId, setWarehouseId] = useState(editing?.warehouseId ?? mainPoint?.id ?? "");
  const [lines, setLines] = useState<Line[]>(() =>
    data.lines.map((line, index) => ({
      ...line,
      key: `${line.variantId}-${index}`,
      quantity: String(line.quantity),
      price: String(line.price),
      discount: line.discount ? String(line.discount) : "",
    })),
  );
  const [discount, setDiscount] = useState(editing?.discount ? String(editing.discount) : "");
  const [delivery, setDelivery] = useState<Delivery>((editing?.delivery as Delivery) ?? "pickup");
  const [address, setAddress] = useState(editing?.deliveryAddress ?? "");
  const [when, setWhen] = useState(editing?.deliveryWhen ?? "");
  const [deliveryCost, setDeliveryCost] = useState(editing?.deliveryCost ? String(editing.deliveryCost) : "");
  const [courier, setCourier] = useState(editing?.courier ?? "");
  const [managerId, setManagerId] = useState(editing?.managerId ?? data.selfId);
  const [comment, setComment] = useState(editing?.comment ?? "");
  const [payTerm, setPayTerm] = useState<PayTerm>((editing?.payTerm as PayTerm) ?? "on_delivery");
  const [prepayment, setPrepayment] = useState("");
  const [methodId, setMethodId] = useState(data.methods[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const itemsTotal = round2(
    lines.reduce((sum, line) => {
      const amount = num(line.quantity) * num(line.price) - num(line.discount || "0");
      return Number.isFinite(amount) ? sum + amount : sum;
    }, 0),
  );
  const orderDiscount = num(discount || "0");
  const cost = delivery === "pickup" ? 0 : num(deliveryCost || "0");
  const total = round2(itemsTotal - (Number.isFinite(orderDiscount) ? orderDiscount : 0) + (Number.isFinite(cost) ? cost : 0));
  const prepaid = typedSum(prepayment || "0");

  const addLine = (hit: OrderVariantHit) => {
    setLines((current) => {
      const same = current.find((line) => line.variantId === hit.variantId);
      if (same) {
        return current.map((line) => (line === same ? { ...line, quantity: String(round2(num(line.quantity) + 1)) } : line));
      }
      return [...current, { ...hit, key: `${hit.variantId}-${Date.now()}`, quantity: "1", price: String(hit.price), discount: "" }];
    });
  };

  const update = (key: string, patch: Partial<Line>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const save = async () => {
    setError(null);
    if (!customer && !newCustomer) return setError("Выберите клиента или добавьте нового.");
    if (lines.length === 0) return setError("Добавьте в заказ товары.");
    setSaving(true);
    const result = await saveOrderAction({
      id: editing?.id ?? null,
      channel,
      customerId: customer?.id ?? null,
      newCustomer: customer ? null : newCustomer,
      warehouseId,
      lines: lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity, price: line.price, discount: line.discount || 0 })),
      discount: discount || 0,
      delivery,
      deliveryAddress: address,
      deliveryWhen: when,
      deliveryCost: deliveryCost || 0,
      courier,
      managerId,
      comment,
      payTerm,
      prepayment: !editing && prepaid > 0 ? { amount: prepayment, methodId } : null,
    });
    if (!result.ok) {
      setSaving(false);
      setError(result.error);
      return;
    }
    router.push(`/dashboard/orders/${result.data.id}`);
    router.refresh();
  };

  const pointName = data.points.find((point) => point.id === warehouseId)?.name ?? "";

  return (
    <div className="space-y-4">
      <PageHeader
        title={editing ? `Заказ № ${editing.number} — изменение` : "Новый заказ"}
        back={editing ? { href: `/dashboard/orders/${editing.id}`, label: `Заказ № ${editing.number}` } : { href: "/dashboard/orders", label: "Заказы" }}
        action={
          <>
            <Button variant="outline" onClick={() => router.back()} disabled={saving}>
              Отмена
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : <Check />}
              {editing ? "Сохранить" : "Создать заказ"}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm text-muted-foreground">Откуда заказ:</span>
        <Segmented
          value={channel}
          onChange={setChannel}
          phoneCols={3}
          options={ONLINE_CHANNELS.map((value) => ({
            value,
            label: (
              <>
                <ChannelIcon channel={value} className="size-4" />
                {CHANNEL_LABELS[value]}
              </>
            ),
          }))}
        />
      </div>

      {error ? (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Закрыть" className="opacity-60 hover:opacity-100">
            ×
          </button>
        </div>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <CustomerPicker
            customer={customer}
            newCustomer={newCustomer}
            canCreate
            onPick={(hit) => {
              setCustomer(hit);
              setNewCustomer(null);
              if (hit?.addresses[0] && !address) setAddress(hit.addresses[0].address);
            }}
            onNew={(value) => {
              setCustomer(null);
              setNewCustomer(value);
            }}
          />

          <Card className="overflow-visible">
            <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
              <h3 className="text-sm font-semibold">Товары</h3>
              <label className="flex w-full items-center gap-2 whitespace-nowrap text-sm text-muted-foreground sm:ml-auto sm:w-auto">
                Собирать с:
                <select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} className={cn(selectClassName, "h-9 min-w-0 flex-1 sm:w-56 sm:flex-none")}>
                  {data.points.map((point) => (
                    <option key={point.id} value={point.id}>
                      {point.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="px-4 py-3">
              <GoodsSearch warehouseId={warehouseId} onPick={addLine} />
            </div>
            <div className="overflow-x-auto">
              {/*
                A phone: every line is a block of two rows — the item, then quantity, price, discount and sum — no table.
                From sm it is a table. «Где есть» is a column of its own only on a wide screen; below that it is a line under the name.
              */}
              <table className="block w-full text-sm sm:table sm:min-w-[560px] min-[1440px]:min-w-[760px]">
                <thead className="hidden sm:table-header-group">
                  <tr className="whitespace-nowrap border-y bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2">Товар</th>
                    <th className="hidden px-3 py-2 2xl:table-cell">Где есть</th>
                    <th className="w-20 px-2 py-2 text-right min-[1440px]:w-24">Кол-во</th>
                    <th className="w-24 px-2 py-2 text-right min-[1440px]:w-28">Цена</th>
                    <th className="w-20 px-2 py-2 text-right min-[1440px]:w-24">Скидка</th>
                    <th className="w-24 px-3 py-2 text-right min-[1440px]:w-28">Сумма</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="block border-t sm:table-row-group sm:border-t-0">
                  {lines.length === 0 ? (
                    <tr className="block sm:table-row">
                      <td colSpan={7} className="block px-4 py-8 text-center text-muted-foreground sm:table-cell">
                        Найдите товар по названию, артикулу или штрих-коду.
                      </td>
                    </tr>
                  ) : null}
                  {lines.map((line) => {
                    const here = line.stock.find((entry) => entry.warehouseId === warehouseId)?.free ?? 0;
                    const amount = num(line.quantity) * num(line.price) - num(line.discount || "0");
                    // A service has no stock: it cannot be short.
                    const short = !line.isService && num(line.quantity) > here;
                    const stockNote = line.isService ? (
                      <span className="text-muted-foreground">{line.priceAtSale ? "услуга — цену укажите в строке" : "услуга — остатка нет"}</span>
                    ) : (
                      <>
                        <StockHint stock={line.stock} warehouseId={warehouseId} />
                        {short ? <span className="mt-0.5 block font-medium text-red-600">на «{pointName}» не хватит</span> : null}
                      </>
                    );
                    const caption = "mb-0.5 block text-[11px] font-normal text-muted-foreground sm:hidden";
                    return (
                      <tr
                        key={line.key}
                        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-x-2 gap-y-2 border-b px-4 py-3 last:border-b-0 sm:table-row"
                      >
                        <td className="col-span-3 row-start-1 block sm:table-cell sm:px-4 sm:py-2">
                          <div className="flex items-center gap-3">
                            {line.image ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={line.image} alt="" className="size-9 shrink-0 rounded-md border object-cover" />
                            ) : (
                              <span className="size-9 shrink-0 rounded-md border bg-slate-50" />
                            )}
                            <div className="min-w-0">
                              <b className="line-clamp-2 [overflow-wrap:anywhere]">{line.name}</b>
                              <span className="text-xs text-muted-foreground">
                                {line.variantLabel ? `${line.variantLabel} · ` : ""}
                                {line.sku}
                              </span>
                              <div className="text-xs 2xl:hidden">{stockNote}</div>
                            </div>
                          </div>
                        </td>
                        <td className="hidden px-3 py-2 text-xs 2xl:table-cell">{stockNote}</td>
                        <td className="row-start-2 block sm:table-cell sm:px-2 sm:py-2">
                          <span className={caption}>Кол-во</span>
                          <Input value={line.quantity} onChange={(event) => update(line.key, { quantity: event.target.value.replace(/[^\d.,]/g, "") })} inputMode="decimal" className="h-9 text-right" aria-label="Количество" />
                        </td>
                        <td className="row-start-2 block sm:table-cell sm:px-2 sm:py-2">
                          <span className={caption}>Цена</span>
                          <Input value={line.price} onChange={(event) => update(line.key, { price: event.target.value.replace(/[^\d.,\s]/g, "") })} inputMode="decimal" className="h-9 text-right" aria-label="Цена" />
                        </td>
                        <td className="row-start-2 block sm:table-cell sm:px-2 sm:py-2">
                          <span className={caption}>Скидка</span>
                          <Input value={line.discount} onChange={(event) => update(line.key, { discount: event.target.value.replace(/[^\d.,\s]/g, "") })} inputMode="decimal" placeholder="—" className="h-9 text-right" aria-label="Скидка" />
                        </td>
                        <td className="row-start-2 block whitespace-nowrap text-right font-semibold tabular-nums sm:table-cell sm:px-3 sm:py-2">
                          <span className={caption}>Сумма</span>
                          <span className="block min-w-14 leading-9 sm:inline sm:leading-normal">{Number.isFinite(amount) ? money(amount) : "—"}</span>
                        </td>
                        <td className="col-start-4 row-start-1 block justify-self-end sm:table-cell sm:px-1 sm:py-2">
                          <button
                            type="button"
                            onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
                            className="rounded-md p-2.5 text-muted-foreground hover:bg-red-50 hover:text-red-600 sm:p-1.5"
                            aria-label="Убрать строку"
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="ml-auto w-full max-w-sm space-y-2 border-t px-4 py-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Товары</span>
                <span className="tabular-nums">{money(itemsTotal)}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Скидка на заказ</span>
                <Input value={discount} onChange={(event) => setDiscount(event.target.value.replace(/[^\d.,\s]/g, ""))} inputMode="decimal" placeholder="0" className="h-8 w-28 text-right" />
              </div>
              {delivery !== "pickup" ? (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Доставка</span>
                  <span className="tabular-nums">{money(Number.isFinite(cost) ? cost : 0)}</span>
                </div>
              ) : null}
              <div className="flex items-center justify-between border-t pt-2 text-base font-semibold">
                <span>Итого</span>
                <span className="tabular-nums">
                  {money(total)} {data.unit}
                </span>
              </div>
            </div>
          </Card>

          <Card className="space-y-4 p-4">
            <h3 className="text-sm font-semibold">Оплата</h3>
            {!editing && data.rights.pay ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Предоплата">
                  <Input value={prepayment} onChange={(event) => setPrepayment(event.target.value.replace(/[^\d.,\s]/g, ""))} inputMode="decimal" placeholder="0" />
                </Field>
                <Field label="Как оплатил">
                  <select value={methodId} onChange={(event) => setMethodId(event.target.value)} className={selectClassName} disabled={!(prepaid > 0)}>
                    {data.methods.map((method) => (
                      <option key={method.id} value={method.id}>
                        {method.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                {prepaid > 0 && prepaid < total ? `Остальное — ${money(total - prepaid)} ${data.unit}` : "Как клиент платит"}
              </span>
              <Segmented value={payTerm} onChange={setPayTerm} phoneCols={2} options={PAY_TERMS.map((value) => ({ value, label: PAY_TERM_LABELS[value] }))} />
            </div>
          </Card>
        </div>

        {/* While the page is one column, the two side cards share a row on a tablet. */}
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-1">
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-semibold">Доставка</h3>
            <Segmented
              value={delivery}
              onChange={setDelivery}
              options={(Object.keys(DELIVERY_LABELS) as Delivery[]).map((value) => ({ value, label: DELIVERY_LABELS[value] }))}
            />
            {delivery === "pickup" ? (
              <p className="text-sm text-muted-foreground">Клиент заберёт с «{pointName}».</p>
            ) : (
              <>
                <Field label="Адрес" hint={customer?.addresses.length ? "из карточки клиента; можно написать новый" : undefined}>
                  <Input value={address} onChange={(event) => setAddress(event.target.value)} list="order-addresses" maxLength={300} placeholder="Улица, дом, квартира" />
                  <datalist id="order-addresses">
                    {customer?.addresses.map((entry) => <option key={entry.id} value={entry.address} />)}
                  </datalist>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Когда">
                    <Input value={when} onChange={(event) => setWhen(event.target.value)} maxLength={100} placeholder="03.12, 18–20" />
                  </Field>
                  <Field label="Стоимость">
                    <Input value={deliveryCost} onChange={(event) => setDeliveryCost(event.target.value.replace(/[^\d.,\s]/g, ""))} inputMode="decimal" placeholder="0" />
                  </Field>
                </div>
                <Field label={delivery === "courier" ? "Курьер" : "Служба доставки"}>
                  <Input value={courier} onChange={(event) => setCourier(event.target.value)} maxLength={120} placeholder={delivery === "courier" ? "Имя курьера" : "Название службы"} />
                </Field>
              </>
            )}
          </Card>

          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-semibold">Менеджер и комментарий</h3>
            <Field label="Менеджер">
              <select value={managerId} onChange={(event) => setManagerId(event.target.value)} className={selectClassName}>
                {data.managers.some((manager) => manager.id === data.selfId) ? null : <option value={data.selfId}>Я</option>}
                {data.managers.map((manager) => (
                  <option key={manager.id} value={manager.id}>
                    {manager.name}
                    {manager.id === data.selfId ? " (я)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Комментарий для своих">
              <Textarea value={comment} onChange={(event) => setComment(event.target.value)} rows={3} maxLength={1000} placeholder="Например: позвонить за час до доставки" />
            </Field>
          </Card>

          <div className="flex gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5 text-sm text-blue-800 md:col-span-2 xl:col-span-1">
            <Info className="mt-0.5 size-4 shrink-0" />
            <span>
              {editing
                ? "Резерв пересчитается по новым товарам. Изменить заказ можно, пока товар не ушёл с точки."
                : "После создания товар встанет в резерв на 24 часа. «Подтвердить» — резерв до выдачи. Деньги — в кассу точки или на безнал."}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function StockHint({ stock, warehouseId }: { stock: OrderVariantHit["stock"]; warehouseId: string }) {
  if (stock.length === 0) return <span className="text-muted-foreground">нигде нет</span>;
  const sorted = [...stock].sort((a, b) => (a.warehouseId === warehouseId ? -1 : b.warehouseId === warehouseId ? 1 : 0));
  return (
    <span className="text-muted-foreground">
      {sorted.map((entry, index) => (
        <span key={entry.warehouseId}>
          {index > 0 ? " · " : ""}
          <span className={cn(entry.warehouseId === warehouseId && "font-semibold text-foreground", entry.free <= 0 && "text-red-500")}>
            {entry.name} {quantityText(entry.free)}
          </span>
        </span>
      ))}
    </span>
  );
}

function GoodsSearch({ warehouseId, onPick }: { warehouseId: string; onPick: (hit: OrderVariantHit) => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<OrderVariantHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setHits([]);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      const result = await findOrderGoods(text);
      setLoading(false);
      if (result.ok) {
        setHits(result.data);
        setActive(0);
        setOpen(true);
        // A scanned barcode or an exact article: added at once.
        if (result.data.length === 1 && (result.data[0].barcode === text || result.data[0].sku.toLowerCase() === text.toLowerCase())) {
          onPick(result.data[0]);
          setQuery("");
          setOpen(false);
        }
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const pick = (hit: OrderVariantHit) => {
    onPick(hit);
    setQuery("");
    setOpen(false);
  };

  return (
    <div ref={box} className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => hits.length > 0 && setOpen(true)}
        onKeyDown={(event) => {
          if (!open || hits.length === 0) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(hits.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            pick(hits[active]);
          } else if (event.key === "Escape") setOpen(false);
        }}
        placeholder="Товар: название, артикул, штрих-код"
        className="pl-9"
      />
      {loading ? <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" /> : null}
      {open && query.trim() ? (
        <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-lg border bg-white shadow-lg">
          {hits.length === 0 && !loading ? <p className="px-3 py-3 text-sm text-muted-foreground">Ничего не нашли.</p> : null}
          {hits.map((hit, index) => {
            const here = hit.stock.find((entry) => entry.warehouseId === warehouseId)?.free ?? 0;
            return (
              <button
                key={hit.variantId}
                type="button"
                onMouseEnter={() => setActive(index)}
                onClick={() => pick(hit)}
                className={cn("flex w-full items-center gap-3 border-b px-3 py-2 text-left text-sm last:border-b-0", index === active ? "bg-primary/5" : "hover:bg-slate-50")}
              >
                {hit.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={hit.image} alt="" className="size-9 shrink-0 rounded-md border object-cover" />
                ) : (
                  <span className="size-9 shrink-0 rounded-md border bg-slate-50" />
                )}
                <span className="min-w-0 flex-1">
                  <b className="block truncate">
                    {hit.name}
                    {hit.variantLabel ? <span className="font-normal text-muted-foreground"> · {hit.variantLabel}</span> : null}
                  </b>
                  <span className="block truncate text-xs">
                    <span className="text-muted-foreground">{hit.sku} · </span>
                    {hit.isService ? (
                      <span className="text-muted-foreground">{hit.priceAtSale ? "услуга · цена при продаже" : "услуга"}</span>
                    ) : (
                      <StockHint stock={hit.stock} warehouseId={warehouseId} />
                    )}
                  </span>
                </span>
                <span className="text-right">
                  <b className="block tabular-nums">{money(hit.price)}</b>
                  {hit.isService ? null : (
                    <span className={cn("text-xs", here > 0 ? "text-emerald-600" : "text-red-500")}>{here > 0 ? `здесь ${quantityText(here)}` : "здесь нет"}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function CustomerPicker({
  customer,
  newCustomer,
  canCreate,
  onPick,
  onNew,
}: {
  customer: CustomerHit | null;
  newCustomer: { name: string; phone: string } | null;
  canCreate: boolean;
  onPick: (hit: CustomerHit | null) => void;
  onNew: (value: { name: string; phone: string } | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(async () => {
      const result = await findCustomers(query);
      if (result.ok) setHits(result.data);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query, open]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const digits = query.replace(/\D/g, "");
  const suggestion = useMemo(
    () => (digits.length >= 9 ? { name: "", phone: query.trim() } : { name: query.trim(), phone: "" }),
    [digits.length, query],
  );

  return (
    <Card className="overflow-visible p-4">
      <h3 className="mb-3 text-sm font-semibold">Клиент</h3>
      {customer ? (
        <div className="flex items-center gap-3 rounded-lg border bg-slate-50/60 px-3 py-2.5">
          <Avatar name={customer.name} />
          <div className="min-w-0">
            <b className="block truncate">
              {customer.name}
              {customer.vip ? <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-700">VIP</span> : null}
            </b>
            <span className="text-xs text-muted-foreground">
              {customer.phone ?? "без телефона"} · {customer.purchases} покупок
              {customer.debt > 0 ? <span className="text-red-600"> · долг {money(customer.debt)}</span> : null}
            </span>
          </div>
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => onPick(null)}>
            Сменить
          </Button>
        </div>
      ) : newCustomer ? (
        <div className="space-y-3 rounded-lg border border-dashed p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <UserPlus className="size-4 text-primary" />
            Новый клиент
            <button type="button" onClick={() => onNew(null)} className="ml-auto rounded p-1 text-muted-foreground hover:bg-slate-100" aria-label="Отменить нового клиента">
              <X className="size-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Имя">
              <Input value={newCustomer.name} onChange={(event) => onNew({ ...newCustomer, name: event.target.value })} maxLength={120} autoFocus={!newCustomer.name} />
            </Field>
            <Field label="Телефон">
              <Input value={newCustomer.phone} onChange={(event) => onNew({ ...newCustomer, phone: event.target.value })} inputMode="tel" placeholder="0555 123 456" />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">Если клиент с этим телефоном уже есть — заказ запишется на него.</p>
        </div>
      ) : (
        <div ref={box} className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            placeholder="Имя или телефон клиента"
            className="pl-9"
          />
          {open ? (
            <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-lg border bg-white shadow-lg">
              {hits.map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => {
                    onPick(hit);
                    setOpen(false);
                    setQuery("");
                  }}
                  className="flex w-full items-center gap-3 border-b px-3 py-2 text-left text-sm hover:bg-slate-50"
                >
                  <Avatar name={hit.name} size="sm" className="size-7 text-[10px]" />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{hit.name}</b>
                    <span className="text-xs text-muted-foreground">
                      {hit.phone ?? "без телефона"} · {hit.purchases} покупок
                    </span>
                  </span>
                  {hit.debt > 0 ? <span className="text-xs font-medium text-red-600">долг {money(hit.debt)}</span> : null}
                </button>
              ))}
              {canCreate ? (
                <button
                  type="button"
                  onClick={() => {
                    onNew(suggestion);
                    setOpen(false);
                    setQuery("");
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-medium text-primary hover:bg-primary/5"
                >
                  <Plus className="size-4" />
                  Новый клиент{query.trim() ? `: ${query.trim()}` : ""}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}
