"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Lock,
  MessageCircle,
  Pencil,
  Phone,
  Printer,
  RotateCcw,
  Send,
  Undo2,
  Wallet,
  X,
} from "lucide-react";

import { plural } from "@/components/customers/customer-parts";
import { Field, Notice, SumInput, money, typedSum } from "@/components/money/money-parts";
import { Avatar, ChannelIcon, StatusBadge, dateTime, quantityText, reserveText } from "@/components/orders/order-parts";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  addOrderCommentAction,
  addOrderPaymentAction,
  cancelOrderAction,
  refundOrderMoneyAction,
  returnOrderGoodsAction,
  setOrderStatus,
} from "@/modules/orders/orders.actions";
import {
  CHANNEL_LABELS,
  DELIVERY_LABELS,
  PAY_TERM_LABELS,
  STATUS_LABELS,
  goodsLeft,
  type OrderPageData,
  type OrderStatus,
  type OrderView,
} from "@/modules/orders/types";

type DialogState = "pay" | "refund" | "cancel" | "return" | null;

const FLAG_LABELS: Record<string, string> = {
  oversold: "продано в минус",
  renumbered: "новый номер",
  big_discount: "большая скидка",
  debt_retail: "долг без имени",
  unknown_customer: "клиент не найден",
};

/** The way of this order: «Отправлен» is skipped for pickup. */
function flowOf(order: OrderView): OrderStatus[] {
  const flow: OrderStatus[] = ["new", "confirmed", "packed", "shipped", "handed", "done"];
  return order.delivery === "pickup" ? flow.filter((status) => status !== "shipped") : flow;
}

const NEXT_LABEL: Partial<Record<OrderStatus, string>> = {
  confirmed: "Подтвердить",
  packed: "Собран",
  shipped: "Отправлен",
  handed: "Выдан",
  done: "Завершить",
};

function whatsappLink(phone: string | null) {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 9) return null;
  return `https://wa.me/${digits.length === 9 ? `996${digits}` : digits.replace(/^0/, "996")}`;
}

export function OrderCardView({ data }: { data: OrderPageData }) {
  const router = useRouter();
  const { order, unit, rights } = data;
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");

  const flow = flowOf(order);
  const left = order.isSale || goodsLeft(order.status);
  const cancelled = order.status === "cancelled";
  const currentIndex = flow.indexOf(order.status);
  const next = !order.isSale && !cancelled && currentIndex >= 0 && currentIndex < flow.length - 1 ? flow[currentIndex + 1] : null;
  const canNext = next ? (next === "confirmed" ? rights.manage : rights.manage || rights.ship) : false;
  const later = !order.isSale && !cancelled ? flow.slice(currentIndex + 2) : [];
  const back = !order.isSale && order.status === "packed" && rights.manage ? ("confirmed" as const) : null;
  const refundable = left ? Math.max(0, -order.due) : order.paid;
  const returnable = left && order.items.some((item) => item.quantity > item.returned);
  const title = order.isSale ? `Продажа ${order.number}` : `Заказ № ${order.number}`;
  const wa = whatsappLink(order.customer.phone);

  const run = async (work: () => Promise<{ ok: true } | { ok: false; error: string }>, success: string) => {
    setBusy(true);
    const result = await work();
    setBusy(false);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.error });
      return false;
    }
    setNotice({ tone: "ok", text: success });
    router.refresh();
    return true;
  };

  const changeStatus = (status: OrderStatus) =>
    run(() => setOrderStatus(order.id, status), `Статус: ${STATUS_LABELS[order.status]} → ${STATUS_LABELS[status]}`);

  const sendComment = async () => {
    if (!comment.trim()) return;
    if (await run(() => addOrderCommentAction(order.id, comment), "Комментарий добавлен")) setComment("");
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={title}
        back={order.isSale ? { href: "/dashboard/sales", label: "Продажи магазинов" } : { href: "/dashboard/orders", label: "Заказы" }}
        badge={
          <>
            <StatusBadge status={order.status} />
            <span className="inline-flex items-center gap-1.5 rounded-full border bg-white px-2 py-0.5 text-xs text-muted-foreground">
              <ChannelIcon channel={order.channel} className="size-4" />
              {order.isSale ? `${order.registerName ?? "Касса"} · ${order.pointName}` : `из ${CHANNEL_LABELS[order.channel]}`} · {dateTime(order.times.created)}
            </span>
          </>
        }
        action={
          <>
            {!order.isSale ? (
              <>
                <Button variant="outline" asChild>
                  <a href={`/print/orders/${order.id}/sheet`} target="_blank" rel="noreferrer">
                    <Printer />
                    Сборочный лист
                  </a>
                </Button>
                <Button variant="outline" asChild>
                  <a href={`/print/orders/${order.id}/invoice`} target="_blank" rel="noreferrer">
                    <FileText />
                    Накладная
                  </a>
                </Button>
              </>
            ) : null}
            {!order.isSale && !left && !cancelled && rights.manage ? (
              <Button variant="outline" asChild>
                <Link href={`/dashboard/orders/${order.id}/edit`}>
                  <Pencil />
                  Изменить
                </Link>
              </Button>
            ) : null}
            {back ? (
              <Button variant="outline" disabled={busy} onClick={() => changeStatus(back)}>
                <Undo2 />
                Назад в «Подтверждён»
              </Button>
            ) : null}
            {next && canNext ? (
              <div className="flex">
                <Button disabled={busy} onClick={() => changeStatus(next)} className={later.length > 0 ? "rounded-r-none" : undefined}>
                  {NEXT_LABEL[next]}
                  <ChevronRight />
                </Button>
                {later.length > 0 && (rights.manage || rights.ship) ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button disabled={busy} className="rounded-l-none border-l border-white/30 px-2" aria-label="Другой статус">
                        <ChevronDown />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {later.map((status) => (
                        <DropdownMenuItem key={status} onSelect={() => changeStatus(status)}>
                          Сразу «{STATUS_LABELS[status]}»
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            ) : null}
          </>
        }
      />

      <Notice notice={notice} onClose={() => setNotice(null)} />

      {!order.isSale ? <Steps order={order} flow={flow} /> : null}
      {cancelled ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          Заказ отменён {order.times.cancelled ? dateTime(order.times.cancelled) : ""}
          {order.cancelReason ? `: ${order.cancelReason}` : ""}. Резерв снят.
        </div>
      ) : null}
      {order.flags.length > 0 ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="size-4" />
            Касса отметила при приёме чека
          </div>
          <ul className="list-disc space-y-0.5 pl-5">
            {order.flags.map((flag, index) => (
              <li key={index}>
                <b>{FLAG_LABELS[flag.kind] ?? flag.kind}:</b> {flag.text}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <div className="space-y-4">
          <ItemsCard order={order} unit={unit} canReturn={returnable && rights.manage} onReturn={() => setDialog("return")} />
          <PaymentsCard
            order={order}
            unit={unit}
            canPay={rights.pay && !cancelled && order.due > 0.004}
            canRefund={rights.pay && refundable > 0.004 && !(left && order.due >= 0)}
            onPay={() => setDialog("pay")}
            onRefund={() => setDialog("refund")}
          />
          <Card className="p-4">
            <h3 className="mb-3 text-sm font-semibold">История и комментарии</h3>
            <ol className="space-y-3 border-l-2 border-slate-100 pl-4">
              {order.events.map((event) => (
                <li key={event.id} className="relative text-sm">
                  <span
                    className={cn(
                      "absolute -left-[21px] top-1.5 size-2.5 rounded-full ring-2 ring-white",
                      event.kind === "payment" ? "bg-emerald-500" : event.kind === "cancel" ? "bg-red-400" : event.kind === "comment" ? "bg-slate-300" : "bg-blue-500",
                    )}
                  />
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <b>{event.authorName}</b>
                    <span className="text-xs text-muted-foreground">{dateTime(event.createdAt)}</span>
                  </div>
                  <div className={cn(event.kind === "comment" && "mt-0.5 rounded-md bg-slate-50 px-2.5 py-1.5")}>{event.text}</div>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex gap-2">
              <Input
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void sendComment();
                }}
                placeholder="Комментарий для своих…"
                maxLength={1000}
              />
              <Button variant="outline" size="icon" disabled={busy || !comment.trim()} onClick={() => void sendComment()} aria-label="Отправить">
                <Send />
              </Button>
            </div>
          </Card>
        </div>

        {/* On a tablet, while the page is one column, the side cards stand two in a row. */}
        <div className="grid content-start gap-4 md:grid-cols-2 lg:grid-cols-1">
          <Card className="p-4">
            <h3 className="mb-3 flex items-center text-sm font-semibold">
              Клиент
              {rights.customers && !order.customer.isRetail ? (
                <Link href={`/dashboard/clients/${order.customer.id}`} className="ml-auto text-xs font-normal text-primary hover:underline">
                  Карточка →
                </Link>
              ) : null}
            </h3>
            <div className="flex items-center gap-3">
              <Avatar name={order.customer.name} />
              <div className="min-w-0">
                <b className="block truncate">
                  {order.customer.name}
                  {order.customer.vip ? <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-700">VIP</span> : null}
                </b>
                <span className="text-xs text-muted-foreground">{order.customer.phone ?? (order.customer.isRetail ? "без имени и телефона" : "без телефона")}</span>
              </div>
            </div>
            {!order.customer.isRetail ? (
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Покупал</dt>
                  <dd className="font-medium">
                    {order.customer.purchases} {plural(order.customer.purchases, "раз", "раза", "раз")} · {money(order.customer.spent)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Долг</dt>
                  <dd className={cn("font-medium", order.customer.debt > 0 ? "text-red-600" : "text-muted-foreground")}>
                    {order.customer.debt > 0 ? `${money(order.customer.debt)} ${unit}` : "нет"}
                  </dd>
                </div>
              </dl>
            ) : null}
            {order.customer.phone ? (
              <div className="mt-3 flex gap-2">
                {wa ? (
                  <Button variant="outline" size="sm" asChild className="text-emerald-700">
                    <a href={wa} target="_blank" rel="noreferrer">
                      <MessageCircle />
                      WhatsApp
                    </a>
                  </Button>
                ) : null}
                <Button variant="outline" size="sm" asChild>
                  <a href={`tel:${order.customer.phone.replace(/[^\d+]/g, "")}`}>
                    <Phone />
                    Позвонить
                  </a>
                </Button>
              </div>
            ) : null}
          </Card>

          {!order.isSale ? (
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">Доставка</h3>
              <dl className="space-y-2 text-sm">
                <Row label="Как">{order.delivery ? DELIVERY_LABELS[order.delivery] : "—"}</Row>
                {order.delivery !== "pickup" ? <Row label="Адрес">{order.deliveryAddress ?? "—"}</Row> : <Row label="Откуда">{order.pointName}</Row>}
                {order.deliveryWhen ? <Row label="Когда">{order.deliveryWhen}</Row> : null}
                {order.courier ? <Row label="Курьер">{order.courier}</Row> : null}
                {order.deliveryCost > 0 ? (
                  <Row label="Стоимость">
                    {money(order.deliveryCost)} {unit}
                  </Row>
                ) : null}
                <Row label="Оплата">{PAY_TERM_LABELS[order.payTerm]}</Row>
              </dl>
            </Card>
          ) : null}

          <Card className={cn("p-4", !order.isSale && "md:col-span-2 lg:col-span-1")}>
            <h3 className="mb-3 text-sm font-semibold">Кто и откуда</h3>
            <dl className="space-y-2 text-sm">
              <Row label={order.isSale ? "Продавец" : "Менеджер"}>
                {order.managerName ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Avatar name={order.managerName} size="sm" />
                    {order.managerName}
                  </span>
                ) : (
                  "—"
                )}
              </Row>
              <Row label="Точка">
                <span>
                  <b>{order.pointName}</b>
                  {!order.isSale && !left ? <small className="block text-xs text-muted-foreground">резерв и сборка отсюда</small> : null}
                </span>
              </Row>
              <Row label="Канал">
                <span className="inline-flex items-center gap-1.5">
                  <ChannelIcon channel={order.channel} />
                  {CHANNEL_LABELS[order.channel]}
                </span>
              </Row>
              {order.isSale && order.times.synced ? <Row label="Пришёл в систему">{dateTime(order.times.synced)}</Row> : null}
              {order.comment ? <Row label="Комментарий">{order.comment}</Row> : null}
            </dl>
          </Card>

          {!order.isSale && !left && !cancelled && rights.manage ? (
            <Button
              variant="outline"
              className="w-full border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 md:col-span-2 lg:col-span-1"
              onClick={() => setDialog("cancel")}
            >
              <X />
              Отменить заказ — резерв снимется
            </Button>
          ) : null}
        </div>
      </div>

      <PayDialog open={dialog === "pay"} data={data} onClose={() => setDialog(null)} onDone={(text) => { setDialog(null); setNotice({ tone: "ok", text }); router.refresh(); }} />
      <RefundDialog
        open={dialog === "refund"}
        data={data}
        limit={refundable}
        onClose={() => setDialog(null)}
        onDone={(text) => {
          setDialog(null);
          setNotice({ tone: "ok", text });
          router.refresh();
        }}
      />
      <CancelDialog
        open={dialog === "cancel"}
        order={order}
        unit={unit}
        onClose={() => setDialog(null)}
        onDone={(text) => {
          setDialog(null);
          setNotice({ tone: "ok", text });
          router.refresh();
        }}
      />
      <ReturnDialog
        open={dialog === "return"}
        data={data}
        onClose={() => setDialog(null)}
        onDone={(text) => {
          setDialog(null);
          setNotice({ tone: "ok", text });
          router.refresh();
        }}
      />
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Steps({ order, flow }: { order: OrderView; flow: OrderStatus[] }) {
  const current = flow.indexOf(order.status);
  const cancelled = order.status === "cancelled";
  // Goods leave the point at the first of these steps.
  const writeOff = flow.find((status) => status === "shipped" || status === "handed");
  const steps = flow.map((status, index) => {
    const done = !cancelled && index < current;
    const now = !cancelled && index === current;
    const time = status === "new" ? order.times.created : order.times[status];
    const note =
      status === "confirmed" && now
        ? "товар в резерве"
        : status === "new" && now && order.reserveUntil
          ? reserveText(order.reserveUntil)
          : status === writeOff && index > current
            ? "списание со склада"
            : null;
    const hint = [
      time && (done || now) ? new Date(time).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bishkek" }) : null,
      note,
    ]
      .filter(Boolean)
      .join(" · ");
    return { status, done, now, hint };
  });
  const nowStep = steps.find((step) => step.now);
  const nextStep = nowStep ? steps[steps.indexOf(nowStep) + 1] : undefined;
  return (
    <Card className="px-4 py-3">
      <ol className="flex items-center">
        {steps.map(({ status, done, now, hint }, index) => (
          <li key={status} className={cn("flex items-center", index < flow.length - 1 && "flex-1")}>
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border-2",
                  done ? "border-emerald-500 bg-emerald-500 text-white" : now ? "border-primary bg-primary/10" : "border-slate-200 bg-white",
                )}
              >
                {done ? <Check className="size-3.5" /> : now ? <span className="size-2 rounded-full bg-primary" /> : null}
              </span>
              <div className="hidden whitespace-nowrap text-sm leading-tight lg:block">
                <div className={cn(now ? "font-semibold text-primary" : done ? "font-medium" : "text-muted-foreground")}>{STATUS_LABELS[status]}</div>
                <div className="text-[11px] text-muted-foreground">{hint}</div>
              </div>
            </div>
            {index < flow.length - 1 ? <div className={cn("mx-1.5 h-0.5 min-w-2 flex-1 rounded lg:mx-3", done ? "bg-emerald-400" : "bg-slate-200")} /> : null}
          </li>
        ))}
      </ol>
      {/* Six names in a row fit only from lg. Narrower, the circles show the way and the lines under them name this step and the next. */}
      {!nowStep ? <p className="mt-2 text-xs text-muted-foreground lg:hidden">{flow.map((status) => STATUS_LABELS[status]).join(" → ")}</p> : null}
      {nowStep ? (
        <div className="mt-2 text-sm leading-tight lg:hidden">
          <b className="text-primary">{STATUS_LABELS[nowStep.status]}</b>
          {nowStep.hint ? <span className="text-xs text-muted-foreground"> · {nowStep.hint}</span> : null}
          {nextStep ? (
            <div className="mt-0.5 text-xs text-muted-foreground">
              Дальше — {STATUS_LABELS[nextStep.status]}
              {nextStep.hint ? ` · ${nextStep.hint}` : ""}
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function ItemsCard({ order, unit, canReturn, onReturn }: { order: OrderView; unit: string; canReturn: boolean; onReturn: () => void }) {
  const left = order.isSale || goodsLeft(order.status);
  const holding = !left && order.status !== "cancelled";
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center border-b px-4 py-3">
        <h3 className="text-sm font-semibold">Товары</h3>
        {canReturn ? (
          <Button variant="outline" size="sm" className="ml-auto" onClick={onReturn}>
            <RotateCcw />
            Возврат товара
          </Button>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        {/*
          On a phone: the name with «количество × цена» under it and the sum; the middle columns come back from sm.
          Beside the side column on a small laptop (lg) the discount is a red line under the price, not a column.
        */}
        <table className="w-full text-sm sm:min-w-[500px]">
          <thead>
            <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <th className="px-4 py-2">Товар</th>
              <th className="hidden px-3 py-2 text-right sm:table-cell">Кол-во</th>
              <th className="hidden px-3 py-2 text-right sm:table-cell">Цена</th>
              <th className="hidden px-3 py-2 text-right sm:table-cell lg:hidden xl:table-cell">Скидка</th>
              <th className="px-4 py-2 text-right">Сумма</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => {
              // Nothing is held for a service, so nothing of it is missing.
              const short = holding && !item.isService ? Math.max(0, item.quantity - item.reserved) : 0;
              return (
                <tr key={item.id} className="border-b last:border-b-0">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-3">
                      {item.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={item.image} alt="" className="size-10 shrink-0 rounded-md border object-cover" />
                      ) : (
                        <span className="size-10 shrink-0 rounded-md border bg-slate-50" />
                      )}
                      <div className="min-w-0">
                        <Link href={`/dashboard/products/${item.productId}/edit`} className="font-medium [overflow-wrap:anywhere] hover:text-primary">
                          {item.name}
                        </Link>
                        <div className="whitespace-nowrap text-xs tabular-nums sm:hidden">
                          {quantityText(item.quantity)} × {money(item.price)}
                          {item.discount > 0 ? <span className="text-red-600"> − {money(item.discount)}</span> : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          {item.variantLabel ? <span>{item.variantLabel}</span> : null}
                          {item.sku ? <span>{item.sku}</span> : null}
                          {item.isService ? <span className="rounded bg-violet-50 px-1 font-medium text-violet-700">услуга</span> : null}
                          {holding && short === 0 && !item.isService ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1 font-medium text-blue-700">
                              <Lock className="size-3" />в резерве
                            </span>
                          ) : null}
                          {short > 0 ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-red-50 px-1 font-medium text-red-600">
                              <AlertTriangle className="size-3" />
                              не хватает {quantityText(short)} (свободно {quantityText(Math.max(0, item.free ?? 0))})
                            </span>
                          ) : null}
                          {item.returned > 0 ? <span className="rounded bg-orange-50 px-1 font-medium text-orange-700">возвращено {quantityText(item.returned)}</span> : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell">{quantityText(item.quantity)}</td>
                  <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell">
                    {money(item.price)}
                    {item.discount > 0 ? <span className="hidden text-xs text-red-600 lg:block xl:hidden">−{money(item.discount)}</span> : null}
                  </td>
                  <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell lg:hidden xl:table-cell">
                    {item.discount > 0 ? <span className="text-red-600">−{money(item.discount)}</span> : "—"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{money(item.amount)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto w-full max-w-xs space-y-1 border-t px-4 py-3 text-sm">
        <div className="flex justify-between">
          <dt className="text-muted-foreground">Товары</dt>
          <dd className="tabular-nums">{money(order.itemsTotal)}</dd>
        </div>
        {order.discount > 0 ? (
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Скидка на {order.isSale ? "чек" : "заказ"}</dt>
            <dd className="tabular-nums text-red-600">−{money(order.discount)}</dd>
          </div>
        ) : null}
        {order.deliveryCost > 0 ? (
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Доставка</dt>
            <dd className="tabular-nums">{money(order.deliveryCost)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between border-t pt-1 text-base font-semibold">
          <dt>Итого</dt>
          <dd className="tabular-nums">
            {money(order.total)} {unit}
          </dd>
        </div>
        {order.returned > 0 ? (
          <div className="flex justify-between text-orange-700">
            <dt>Возвращено товара</dt>
            <dd className="tabular-nums">−{money(order.returned)}</dd>
          </div>
        ) : null}
      </dl>
      {order.returns.length > 0 ? (
        <div className="border-t bg-orange-50/40 px-4 py-3 text-sm">
          {order.returns.map((entry) => (
            <div key={entry.id} className="py-1">
              <b>Возврат {dateTime(entry.createdAt)}</b> · {entry.items} · {money(entry.amount)} {unit}
              {entry.refunded > 0 ? `, деньгами ${money(entry.refunded)}` : ""}
              <span className="text-muted-foreground">
                {" "}
                · {entry.reason ?? ""} · {entry.byName}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
}

function PaymentsCard({
  order,
  unit,
  canPay,
  canRefund,
  onPay,
  onRefund,
}: {
  order: OrderView;
  unit: string;
  canPay: boolean;
  canRefund: boolean;
  onPay: () => void;
  onRefund: () => void;
}) {
  // Money is owed once the customer has the goods; on the way it is still «при получении».
  const owed = order.isSale || order.status === "handed" || order.status === "done";
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <h3 className="text-sm font-semibold">Оплаты</h3>
        <div className="ml-auto flex gap-2">
          {canRefund ? (
            <Button variant="outline" size="sm" onClick={onRefund}>
              <Undo2 />
              Вернуть деньги
            </Button>
          ) : null}
          {canPay ? (
            <Button size="sm" onClick={onPay}>
              <Wallet />
              Оплата
            </Button>
          ) : null}
        </div>
      </div>
      {order.payments.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">Оплат ещё не было.</p> : null}
      {order.payments.map((payment) => (
        <div
          key={payment.id}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b px-4 py-2.5 text-sm last:border-b-0 sm:grid-cols-[110px_minmax(0,1fr)_auto]",
            payment.cancelled && "opacity-50",
          )}
        >
          <span className="hidden text-muted-foreground sm:block">{dateTime(payment.createdAt)}</span>
          <div className="min-w-0">
            <b className={cn(payment.cancelled && "line-through")}>
              {payment.refund ? "Возврат денег" : "Оплата"} · {payment.method ?? "—"}
            </b>
            <small className="block text-xs text-muted-foreground">
              <span className="sm:hidden">{dateTime(payment.createdAt)} · </span>
              операция № {String(payment.number).padStart(4, "0")} · {payment.byName}
              {payment.cancelled ? " · отменена" : ""}
            </small>
          </div>
          <b className={cn("whitespace-nowrap tabular-nums", payment.refund ? "text-red-600" : "text-emerald-600")}>
            {payment.refund ? "−" : "+"}
            {money(payment.amount)}
          </b>
        </div>
      ))}
      {order.status !== "cancelled" ? (
        <div
          className={cn(
            "flex items-center gap-2 border-t px-4 py-2.5 text-sm",
            order.due > 0.004 ? "bg-amber-50 text-amber-800" : order.due < -0.004 ? "bg-blue-50 text-blue-800" : "bg-emerald-50 text-emerald-800",
          )}
        >
          <Wallet className="size-4" />
          {order.due > 0.004 ? (
            <span>
              Осталось <b>{money(order.due)} {unit}</b>
              {owed ? " — долг клиента" : ` — ${PAY_TERM_LABELS[order.payTerm]}`}
            </span>
          ) : order.due < -0.004 ? (
            <span>
              Переплата <b>{money(-order.due)} {unit}</b> — верните клиенту
            </span>
          ) : (
            <span>Оплачено полностью</span>
          )}
        </div>
      ) : null}
    </Card>
  );
}

function DialogShell({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(value) => (!value ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          {description ? <DialogDescription className="text-sm text-muted-foreground">{description}</DialogDescription> : null}
        </DialogHeader>
        <DialogBody className="space-y-4">{children}</DialogBody>
        <DialogFooter>{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({ open, data, onClose, onDone }: { open: boolean; data: OrderPageData; onClose: () => void; onDone: (text: string) => void }) {
  const { order, unit } = data;
  const [amount, setAmount] = useState("");
  const [methodId, setMethodId] = useState(data.methods[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = typedSum(amount || String(Math.max(0, order.due)));

  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await addOrderPaymentAction({ orderId: order.id, amount: Number.isFinite(value) ? value : amount, methodId });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setAmount("");
    onDone(`Оплата ${money(value)} ${unit} принята${result.data.due > 0 ? `, осталось ${money(result.data.due)}` : ""}`);
  };

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      title={`Оплата по ${order.isSale ? "чеку" : "заказу №"} ${order.number}`}
      description={`К оплате ${money(Math.max(0, order.due))} ${unit}. Наличные попадут в кассу точки «${order.pointName}».`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy || !methodId || !(value > 0)} onClick={() => void submit()}>
            Принять {Number.isFinite(value) && value > 0 ? `${money(value)} ${unit}` : ""}
          </Button>
        </>
      }
    >
      <Field label="Сумма">
        <SumInput value={amount} onChange={setAmount} unit={unit} label="Сумма" autoFocus />
      </Field>
      <p className="-mt-2 text-xs text-muted-foreground">Пусто — весь остаток {money(Math.max(0, order.due))}.</p>
      <Field label="Как заплатил">
        <select value={methodId} onChange={(event) => setMethodId(event.target.value)} className={selectClassName}>
          {data.methods.map((method) => (
            <option key={method.id} value={method.id}>
              {method.name}
            </option>
          ))}
        </select>
      </Field>
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
    </DialogShell>
  );
}

function RefundDialog({
  open,
  data,
  limit,
  onClose,
  onDone,
}: {
  open: boolean;
  data: OrderPageData;
  limit: number;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const { order, unit } = data;
  const methods = data.methods.filter((method) => !method.incomeOnly);
  const [amount, setAmount] = useState("");
  const [methodId, setMethodId] = useState(methods[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = typedSum(amount || String(limit));

  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await refundOrderMoneyAction({ orderId: order.id, amount: Number.isFinite(value) ? value : amount, methodId, reason });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setAmount("");
    setReason("");
    onDone(`Клиенту возвращено ${money(value)} ${unit}`);
  };

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      title="Вернуть деньги клиенту"
      description={`Без возврата товара: ${goodsLeft(order.status) || order.isSale ? "переплата" : "предоплата перед отменой"} — до ${money(limit)} ${unit}.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy || !methodId || !(value > 0)} onClick={() => void submit()}>
            Вернуть {Number.isFinite(value) && value > 0 ? `${money(value)} ${unit}` : ""}
          </Button>
        </>
      }
    >
      <Field label="Сумма">
        <SumInput value={amount} onChange={setAmount} unit={unit} label="Сумма" autoFocus />
      </Field>
      <Field label="Как вернуть">
        <select value={methodId} onChange={(event) => setMethodId(event.target.value)} className={selectClassName}>
          {methods.map((method) => (
            <option key={method.id} value={method.id}>
              {method.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Причина">
        <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} placeholder="Например: клиент передумал" />
      </Field>
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
    </DialogShell>
  );
}

function CancelDialog({ open, order, unit, onClose, onDone }: { open: boolean; order: OrderView; unit: string; onClose: () => void; onDone: (text: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await cancelOrderAction(order.id, reason);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onDone(`Заказ № ${order.number} отменён, резерв снят`);
  };
  return (
    <DialogShell
      open={open}
      onClose={onClose}
      title={`Отменить заказ № ${order.number}?`}
      description={
        order.paid > 0
          ? `По заказу оплачено ${money(order.paid)} ${unit} — сначала верните деньги клиенту.`
          : "Товар перестанет быть в резерве. Отменённый заказ останется в истории."
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Не отменять
          </Button>
          <Button disabled={busy || !reason.trim()} onClick={() => void submit()} className="bg-red-600 hover:bg-red-700">
            Отменить заказ
          </Button>
        </>
      }
    >
      <Field label="Причина">
        <Textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} rows={3} placeholder="Например: клиент не отвечает" autoFocus />
      </Field>
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
    </DialogShell>
  );
}

/** What a line cost the customer after its share of the order discount (the server counts exactly). */
function lineNet(order: OrderView, itemId: string) {
  const index = order.items.findIndex((item) => item.id === itemId);
  let left = order.discount;
  let net = 0;
  order.items.forEach((item, position) => {
    const share =
      position === order.items.length - 1
        ? Math.min(left, item.amount)
        : Math.min(left, Math.round((order.itemsTotal > 0 ? (item.amount / order.itemsTotal) * order.discount : 0) * 100) / 100);
    left = Math.round((left - share) * 100) / 100;
    if (position === index) net = Math.round((item.amount - share) * 100) / 100;
  });
  return net;
}

function ReturnDialog({ open, data, onClose, onDone }: { open: boolean; data: OrderPageData; onClose: () => void; onDone: (text: string) => void }) {
  const { order, unit } = data;
  const methods = data.methods.filter((method) => !method.incomeOnly);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [methodId, setMethodId] = useState(methods[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const lines = order.items.filter((item) => item.quantity > item.returned);
  const estimate = useMemo(
    () =>
      lines.reduce((sum, item) => {
        const quantity = Number(String(picked[item.id] ?? "").replace(",", "."));
        return quantity > 0 ? sum + (lineNet(order, item.id) * quantity) / item.quantity : sum;
      }, 0),
    [lines, order, picked],
  );
  const refund = Math.min(estimate, Math.max(0, order.paid));

  const submit = async () => {
    setBusy(true);
    setError(null);
    const items = Object.entries(picked)
      .filter(([, quantity]) => Number(String(quantity).replace(",", ".")) > 0)
      .map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
    const result = await returnOrderGoodsAction({ orderId: order.id, items, methodId: refund > 0 && data.rights.pay ? methodId : null, reason });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setPicked({});
    setReason("");
    onDone(
      `Возврат на ${money(result.data.amount)} ${unit} оформлен${result.data.refunded > 0 ? `, клиенту вернули ${money(result.data.refunded)}` : ""}. Товар снова на «${order.pointName}».`,
    );
  };

  return (
    <DialogShell
      open={open}
      onClose={onClose}
      title="Возврат товара"
      description={`Товар вернётся на «${order.pointName}». Деньги — не больше оплаченного; остальное уменьшит долг клиента.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={busy || estimate <= 0 || !reason.trim() || (refund > 0 && data.rights.pay && !methodId)} onClick={() => void submit()}>
            Оформить возврат
          </Button>
        </>
      }
    >
      <div className="divide-y rounded-lg border">
        {lines.map((item) => {
          const max = item.quantity - item.returned;
          return (
            <div key={item.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <b className="line-clamp-2">{item.name}</b>
                <small className="text-xs text-muted-foreground">
                  {item.variantLabel ? `${item.variantLabel} · ` : ""}можно вернуть {quantityText(max)} · {money(lineNet(order, item.id) / item.quantity)} {unit}/шт
                </small>
              </div>
              <Input
                value={picked[item.id] ?? ""}
                onChange={(event) => setPicked((current) => ({ ...current, [item.id]: event.target.value.replace(/[^\d.,]/g, "") }))}
                inputMode="decimal"
                placeholder="0"
                className="h-9 w-20 text-right"
                aria-label={`Сколько вернуть: ${item.name}`}
              />
            </div>
          );
        })}
      </div>
      <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
        На сумму ≈ <b>{money(estimate)} {unit}</b>
        {refund > 0 ? (
          <>
            , деньгами — <b>{money(refund)}</b>
          </>
        ) : (
          " — уменьшит долг"
        )}
      </div>
      {refund > 0 && data.rights.pay ? (
        <Field label="Как вернуть деньги">
          <select value={methodId} onChange={(event) => setMethodId(event.target.value)} className={selectClassName}>
            {methods.map((method) => (
              <option key={method.id} value={method.id}>
                {method.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Причина">
        <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} placeholder="Например: брак или не подошёл" />
      </Field>
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
    </DialogShell>
  );
}
