"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronLeft, Loader2, MessageCircle, Pencil, Plus, Trash2 } from "lucide-react";

import { CustomerDialog } from "@/components/customers/customer-dialog";
import {
  ChannelIcon,
  CustomerAvatar,
  OrderStatusBadge,
  SOURCE_PHRASES,
  SystemTag,
  VipTag,
  fullDate,
  localDay,
  orderLabel,
  plural,
} from "@/components/customers/customer-parts";
import { Notice, dayLong, dayMonth, money, timeOf } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { operationNumber } from "@/modules/money/types";
import { addCustomerTask, deleteCustomerTask, saveCustomerNote, setCustomerTaskDone } from "@/modules/customers/customers.actions";
import { CUSTOMER_SOURCE_LABELS, type CustomerCard, type CustomerOrderRow, type CustomerTask } from "@/modules/customers/types";

type Tab = "orders" | "payments" | "tasks";
type NoticeState = { tone: "ok" | "error"; text: string } | null;
type TaskChange = "done" | "open" | "deleted";

const BASE = "/dashboard/clients";

function Stat({ label, value, sub, tone, unit }: { label: string; value: string; sub: string; tone?: string; unit?: string }) {
  return (
    <Card className="px-4 py-3">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <b className={cn("block whitespace-nowrap text-lg font-bold tabular-nums sm:text-xl", tone)}>
        {value}
        {unit ? <span className="ml-1 text-sm font-medium text-muted-foreground">{unit}</span> : null}
      </b>
      <span className="block text-xs text-muted-foreground">{sub}</span>
    </Card>
  );
}

/** «оплачен», «предоплата 3 000», «долг 4 500», «не оплачен». */
function PayState({ row }: { row: CustomerOrderRow }) {
  if (row.status === "cancelled") return <span className="text-slate-300">—</span>;
  const net = row.total - row.returned;
  const tag = "inline-block whitespace-nowrap rounded px-1.5 py-px text-[11px] font-bold";
  if (row.returned > 0 && net <= 0.004) return <span className={cn(tag, "bg-slate-100 text-slate-600")}>возвращён</span>;
  if (row.paid >= net - 0.004) return <span className={cn(tag, "bg-emerald-50 text-emerald-700")}>оплачен</span>;
  if (row.due > 0) return <span className={cn(tag, "bg-red-50 text-red-600")}>долг {money(row.due)}</span>;
  if (row.paid > 0) return <span className={cn(tag, "bg-amber-50 text-amber-700")}>предоплата {money(row.paid)}</span>;
  return <span className={cn(tag, "bg-red-50 text-red-600")}>не оплачен</span>;
}

function taskMeta(task: CustomerTask, done: boolean, today: string) {
  if (done) {
    const when = task.doneAt ? dayMonth(localDay(task.doneAt), today) : null;
    return { text: ["сделано", when, task.doneByName].filter(Boolean).join(" · "), late: false, soon: false };
  }
  const who = task.assigneeName ?? task.createdByName;
  if (!task.dueOn) return { text: `без срока · ${who}`, late: false, soon: false };
  if (task.dueOn < today) return { text: `просрочено, ${dayMonth(task.dueOn, today)} · ${who}`, late: true, soon: false };
  if (task.dueOn === today) return { text: `сегодня · ${who}`, late: false, soon: true };
  return { text: `${dayMonth(task.dueOn, today)} · ${who}`, late: false, soon: true };
}

function TaskCheck({ done, disabled, label, onClick }: { done: boolean; disabled: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "relative mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded border transition-colors after:absolute after:-inset-2.5 after:content-[''] disabled:cursor-default sm:after:hidden",
        done ? "border-primary bg-primary text-white" : "border-slate-300 bg-white enabled:hover:border-primary",
      )}
    >
      {done ? <Check className="size-3.5" /> : null}
    </button>
  );
}

function TaskDelete({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="Удалить задачу"
      className="-my-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 sm:my-0 sm:size-auto sm:p-1 sm:opacity-0 sm:group-hover:opacity-100"
    >
      <Trash2 className="size-3.5" />
    </button>
  );
}

function TaskItem({
  task,
  done,
  today,
  canManage,
  busy,
  onToggle,
  onDelete,
}: {
  task: CustomerTask;
  done: boolean;
  today: string;
  canManage: boolean;
  busy: boolean;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const meta = taskMeta(task, done, today);
  return (
    <div className="group flex items-start gap-2.5 border-t border-dashed py-2 text-sm first:border-t-0 first:pt-0">
      <TaskCheck done={done} disabled={!canManage || busy} label={done ? "Вернуть в работу" : "Отметить сделанной"} onClick={onToggle} />
      <div className="min-w-0 flex-1">
        <span className={cn("block break-words", done ? "text-muted-foreground line-through" : "font-medium")}>{task.text}</span>
        <span className={cn("block text-xs text-muted-foreground", meta.late && "font-medium text-red-600", meta.soon && "text-amber-700")}>
          {meta.text}
        </span>
      </div>
      {canManage ? <TaskDelete onClick={onDelete} disabled={busy} /> : null}
    </div>
  );
}

function AddTaskForm({ customerId, today, onDone, onCancel }: { customerId: string; today: string; onDone: () => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function submit() {
    setError(null);
    if (!text.trim()) return setError("Напишите, что сделать.");
    startTransition(async () => {
      const result = await addCustomerTask({ customerId, text, dueOn: dueOn || null });
      if (!result.ok) return setError(result.error);
      setText("");
      setDueOn("");
      onDone();
    });
  }

  return (
    <form
      className="mt-3 space-y-2 rounded-lg border bg-slate-50 p-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Input value={text} onChange={(event) => setText(event.target.value)} placeholder="Позвонить: привезли нужный товар" autoFocus maxLength={300} aria-label="Задача" />
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={dueOn} min={today} onChange={(event) => setDueOn(event.target.value)} className="h-9 w-40" aria-label="Срок" />
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          Отмена
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          Добавить
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function NotePanel({ customerId, note, canManage }: { customerId: string; note: string | null; canManage: boolean }) {
  const [value, setValue] = useState(note ?? "");
  const [saved, setSaved] = useState(note ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const dirty = value.trim() !== saved.trim();

  async function save() {
    if (!dirty || state === "saving") return;
    const next = value;
    setState("saving");
    setError(null);
    const result = await saveCustomerNote(customerId, next);
    if (!result.ok) {
      setState("error");
      setError(result.error);
      return;
    }
    setSaved(next);
    setState("saved");
  }

  if (!canManage) {
    return (
      <Card className="p-4">
        <h3 className="mb-2 text-sm font-semibold">Заметка</h3>
        {note ? (
          <p className="whitespace-pre-line rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{note}</p>
        ) : (
          <p className="text-sm text-muted-foreground">Заметки нет.</p>
        )}
      </Card>
    );
  }

  return (
    <Card className="p-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        Заметка
        <span className="flex-1" />
        {state === "saving" ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
        {state === "saved" && !dirty ? <span className="text-xs font-normal text-emerald-700">Сохранено</span> : null}
      </h3>
      <Textarea
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          if (state === "saved") setState("idle");
        }}
        onBlur={save}
        maxLength={2000}
        rows={4}
        placeholder="Пожелания, что обычно берёт, когда удобно звонить"
        aria-label="Заметка о клиенте"
        className="min-h-24 border-amber-200 bg-amber-50/60 text-amber-950 placeholder:text-amber-900/40"
      />
      {error ? (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {error}
        </p>
      ) : null}
      {dirty ? (
        <div className="mt-2 flex justify-end">
          <Button size="sm" onClick={save} disabled={state === "saving"}>
            Сохранить
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

export function CustomerCardView({ data }: { data: CustomerCard }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("orders");
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<NoticeState>(null);
  // Task changes sent to the server and not yet back in the data.
  const [changes, setChanges] = useState<Record<string, TaskChange>>({});
  const [seenTasks, setSeenTasks] = useState(data.tasks);
  if (seenTasks !== data.tasks) {
    setSeenTasks(data.tasks);
    setChanges({});
  }

  const canManage = data.rights.manage;
  const withTasks = !data.isRetail;
  const { stats } = data;
  const tasks = data.tasks.filter((task) => changes[task.id] !== "deleted");
  const isDone = (task: CustomerTask) => (changes[task.id] ? changes[task.id] === "done" : Boolean(task.doneAt));
  const openTasks = tasks.filter((task) => !isDone(task));
  const doneTasks = tasks.filter(isDone);

  function refresh() {
    router.refresh();
  }

  async function toggleTask(task: CustomerTask) {
    const done = !isDone(task);
    setChanges((current) => ({ ...current, [task.id]: done ? "done" : "open" }));
    const result = await setCustomerTaskDone(task.id, done);
    if (!result.ok) {
      setChanges((current) => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      return setNotice({ tone: "error", text: result.error });
    }
    refresh();
  }

  async function removeTask(task: CustomerTask) {
    setChanges((current) => ({ ...current, [task.id]: "deleted" }));
    const result = await deleteCustomerTask(task.id);
    if (!result.ok) {
      setChanges((current) => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      return setNotice({ tone: "error", text: result.error });
    }
    refresh();
  }

  const createdOn = localDay(data.createdAt);
  const phrase = data.source ? SOURCE_PHRASES[data.source] : null;
  const whatsapp = data.phone ? `https://wa.me/${phoneDigits(data.phone)}` : null;
  const orderHref = (id: string) => `/dashboard/orders/${id}`;
  const panelTasks = [...openTasks, ...doneTasks.slice(0, 2)];

  const tabs: Array<{ id: Tab; label: string; count: number | null }> = [
    { id: "orders", label: "Заказы и покупки", count: data.ordersTotal },
    { id: "payments", label: "Оплаты", count: data.payments.length },
    ...(withTasks ? [{ id: "tasks" as const, label: "Задачи", count: openTasks.length }] : []),
  ];

  return (
    <div className="space-y-4">
      <div>
        <Link href={BASE} className="inline-flex items-center text-xs text-muted-foreground transition-colors hover:text-primary">
          <ChevronLeft className="size-3.5" />
          Клиенты
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-3">
          <CustomerAvatar name={data.name} seed={data.id} retail={data.isRetail} size="lg" />
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="flex flex-wrap items-center gap-2 text-lg font-semibold leading-tight md:text-xl">
              <span className="min-w-0 break-words">{data.name}</span>
              {data.vip ? <VipTag className="px-2 py-0.5 text-xs" /> : null}
              {data.isRetail ? <SystemTag /> : null}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              {data.isRetail ? (
                <span>продажи без имени и телефона</span>
              ) : (
                <>
                  {data.phone ? <span className="font-medium tabular-nums text-foreground">{formatPhone(data.phone)}</span> : <span>без телефона</span>}
                  {data.instagram || data.telegram ? (
                    <span className="inline-flex gap-1">
                      {data.instagram ? (
                        <a href={`https://instagram.com/${encodeURIComponent(data.instagram)}`} target="_blank" rel="noreferrer">
                          <ChannelIcon channel="instagram" />
                        </a>
                      ) : null}
                      {data.telegram ? (
                        <a href={`https://t.me/${encodeURIComponent(data.telegram)}`} target="_blank" rel="noreferrer">
                          <ChannelIcon channel="telegram" />
                        </a>
                      ) : null}
                    </span>
                  ) : null}
                  <span>
                    клиент с {fullDate(createdOn)}
                    {phrase ? ` · ${phrase}` : ""}
                  </span>
                </>
              )}
            </div>
          </div>
          {/* On a phone the buttons share one row at equal width instead of leaving one alone on a second row. */}
          <div className="flex w-full items-center gap-2 sm:w-auto sm:flex-wrap">
            {whatsapp && !data.isRetail ? (
              <Button asChild className="bg-green-600 text-white hover:bg-green-700 max-sm:flex-1 max-sm:px-2">
                <a href={whatsapp} target="_blank" rel="noreferrer">
                  <MessageCircle />
                  Написать
                </a>
              </Button>
            ) : null}
            {data.rights.createOrder && !data.isRetail ? (
              <Button asChild className="max-sm:flex-1 max-sm:px-2">
                <Link href={`/dashboard/orders/new?customer=${data.id}`}>
                  <Plus />
                  Заказ
                </Link>
              </Button>
            ) : null}
            {canManage ? (
              <Button variant="outline" onClick={() => setEditing(true)} className="max-sm:flex-1 max-sm:px-2">
                <Pencil />
                Изменить
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Покупок"
          value={String(stats.purchases)}
          sub={
            stats.openOrders > 0
              ? `и ${stats.openOrders} ${plural(stats.openOrders, "заказ", "заказа", "заказов")} в работе`
              : "заказов в работе нет"
          }
        />
        <Stat label="Сумма покупок" value={money(stats.spent)} unit={data.unit} sub="за всё время" />
        <Stat
          label="Средний чек"
          value={money(stats.average)}
          unit={data.unit}
          sub={stats.lastAt ? `последняя покупка ${dayMonth(localDay(stats.lastAt), data.today)}` : "покупок пока нет"}
        />
        {stats.debt > 0 ? (
          <Stat label="Долг" value={money(stats.debt)} unit={data.unit} tone="text-red-600" sub="клиент должен нам" />
        ) : stats.debt < 0 ? (
          <Stat label="Переплата" value={money(-stats.debt)} unit={data.unit} tone="text-emerald-700" sub="мы должны клиенту" />
        ) : (
          <Stat label="Долг" value="0" tone="text-slate-300" sub="долга нет" />
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <Card className="min-w-0 overflow-hidden">
          <div className="flex gap-1 overflow-x-auto border-b px-4">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  "-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
                  tab === item.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
                {item.count ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">{item.count}</span> : null}
              </button>
            ))}
            {!data.isRetail ? (
              <span className="whitespace-nowrap px-3 py-2.5 text-sm text-slate-300" title="Появится после подключения бота BotFactory">
                Переписка <small className="hidden text-[11px] sm:inline lg:hidden xl:inline">после подключения бота</small>
              </span>
            ) : null}
          </div>

          {tab === "orders" ? (
            <>
              <div className="overflow-x-auto">
                {/*
                  Seven columns only from 1440 px. Below it the channel is an icon by the number and the payment a tag under
                  the status; a phone also moves the date and the goods under the number. The sum and the status always show.
                */}
                <table className="w-full text-sm">
                  <thead>
                    <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <th className="px-3 py-2.5">№</th>
                      <th className="hidden px-3 py-2.5 sm:table-cell">Дата</th>
                      <th className="hidden px-3 py-2.5 min-[1440px]:table-cell">Откуда</th>
                      <th className="hidden px-3 py-2.5 sm:table-cell">Товары</th>
                      <th className="px-3 py-2.5 text-right">Сумма</th>
                      <th className="px-3 py-2.5">Статус</th>
                      <th className="hidden px-3 py-2.5 min-[1440px]:table-cell">Оплата</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.orders.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                          Покупок и заказов пока нет.
                        </td>
                      </tr>
                    ) : null}
                    {data.orders.map((row) => {
                      const day = localDay(row.date);
                      const cancelled = row.status === "cancelled";
                      return (
                        <tr
                          key={row.id}
                          className={cn(
                            "border-b last:border-b-0",
                            data.rights.orders && "cursor-pointer hover:bg-slate-50",
                            cancelled && "text-muted-foreground",
                          )}
                          onClick={data.rights.orders ? () => router.push(orderHref(row.id)) : undefined}
                        >
                          {/* w-full + max-w-0: the cell that takes the spare width and cuts its long line — this one on a phone, «Товары» from sm. */}
                          <td className="w-full max-w-0 px-3 py-2.5 sm:w-auto sm:max-w-none sm:whitespace-nowrap">
                            <span className="flex items-center gap-1.5 whitespace-nowrap">
                              <ChannelIcon channel={row.channel} className="min-[1440px]:hidden" />
                              {data.rights.orders ? (
                                <Link href={orderHref(row.id)} onClick={(event) => event.stopPropagation()} className="font-semibold text-primary hover:underline">
                                  {orderLabel(row.number)}
                                </Link>
                              ) : (
                                <span className="font-semibold">{orderLabel(row.number)}</span>
                              )}
                            </span>
                            <span className="mt-0.5 block whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:hidden">
                              {dayMonth(day, data.today)} {timeOf(row.date)}
                            </span>
                            {row.items ? <span className="block truncate text-xs text-muted-foreground sm:hidden">{row.items}</span> : null}
                          </td>
                          <td className="hidden whitespace-nowrap px-3 py-2.5 tabular-nums sm:table-cell">
                            {dayMonth(day, data.today)} <span className="text-xs text-muted-foreground">{timeOf(row.date)}</span>
                          </td>
                          <td className="hidden px-3 py-2.5 min-[1440px]:table-cell">
                            <ChannelIcon channel={row.channel} />
                          </td>
                          <td className="hidden w-full max-w-0 px-3 py-2.5 sm:table-cell">
                            <span className="block truncate" title={row.items}>
                              {row.items || <span className="text-muted-foreground">—</span>}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                            <b className={cn("font-semibold", cancelled && "font-normal line-through")}>{money(row.total)}</b>
                            {row.returned > 0 ? <span className="block text-xs text-muted-foreground">возврат −{money(row.returned)}</span> : null}
                          </td>
                          <td className="px-3 py-2.5">
                            {row.isSale ? <span className="whitespace-nowrap text-muted-foreground">чек кассы</span> : <OrderStatusBadge status={row.status} />}
                            {cancelled ? null : (
                              <span className="mt-1 block min-[1440px]:hidden">
                                <PayState row={row} />
                              </span>
                            )}
                          </td>
                          <td className="hidden px-3 py-2.5 min-[1440px]:table-cell">
                            <PayState row={row} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {data.orders.length > 0 ? (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t bg-slate-50/60 px-4 py-2.5 text-xs text-muted-foreground">
                  <span>Значок — откуда: магазин, WhatsApp, Instagram, Telegram, сайт, телефон.</span>
                  {data.ordersTotal > data.orders.length ? (
                    <span className="ml-auto">
                      Показаны последние {data.orders.length} из {data.ordersTotal}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {tab === "payments" ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2.5">Дата</th>
                    <th className="px-3 py-2.5">Заказ</th>
                    <th className="hidden px-3 py-2.5 sm:table-cell">Способ оплаты</th>
                    <th className="px-3 py-2.5 text-right">Сумма, {data.unit}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                        Оплат пока нет.
                      </td>
                    </tr>
                  ) : null}
                  {data.payments.map((row) => (
                    <tr key={row.id} className={cn("border-b last:border-b-0", row.cancelled && "bg-slate-50/60 text-muted-foreground")}>
                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                        {dayMonth(row.date, data.today)}
                        <span className="block text-xs text-muted-foreground">операция № {operationNumber(row.number)}</span>
                      </td>
                      <td className="px-3 py-2.5 sm:whitespace-nowrap">
                        {data.rights.orders ? (
                          <Link href={orderHref(row.orderId)} className="whitespace-nowrap font-medium text-primary hover:underline">
                            {orderLabel(row.orderNumber)}
                          </Link>
                        ) : (
                          <span className="whitespace-nowrap">{orderLabel(row.orderNumber)}</span>
                        )}
                        <span className="block text-xs text-muted-foreground sm:hidden">
                          {row.method ?? "—"}
                          {row.refund ? " · возврат денег" : ""}
                        </span>
                      </td>
                      <td className="hidden px-3 py-2.5 sm:table-cell">
                        {row.method ?? <span className="text-muted-foreground">—</span>}
                        {row.refund ? <span className="block text-xs text-muted-foreground">возврат денег клиенту</span> : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right">
                        <span
                          className={cn(
                            "font-semibold tabular-nums",
                            row.refund ? "text-red-600" : "text-emerald-700",
                            row.cancelled && "font-normal text-muted-foreground line-through",
                          )}
                        >
                          {row.refund ? `−${money(row.amount)}` : money(row.amount)}
                        </span>
                        {row.cancelled ? <span className="block text-xs text-muted-foreground">отменена</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {tab === "tasks" && withTasks ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-10 px-3 py-2.5" />
                    <th className="px-3 py-2.5">Задача</th>
                    <th className="hidden px-3 py-2.5 sm:table-cell">Срок</th>
                    <th className="hidden px-3 py-2.5 sm:table-cell">Поставил</th>
                    <th className="hidden px-3 py-2.5 sm:table-cell">Сделано</th>
                    {canManage ? <th className="w-10 px-2 py-2.5" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {tasks.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        Задач нет.{canManage ? " Добавьте первую в блоке «Задачи» — например, «позвонить, когда привезут товар»." : ""}
                      </td>
                    </tr>
                  ) : null}
                  {tasks.map((task) => {
                    const done = isDone(task);
                    const late = !done && task.dueOn !== null && task.dueOn < data.today;
                    const meta = taskMeta(task, done, data.today);
                    return (
                      <tr key={task.id} className={cn("group border-b align-top last:border-b-0", done && "text-muted-foreground")}>
                        <td className="px-3 py-2.5">
                          <TaskCheck
                            done={done}
                            disabled={!canManage || task.id in changes}
                            label={done ? "Вернуть в работу" : "Отметить сделанной"}
                            onClick={() => toggleTask(task)}
                          />
                        </td>
                        <td className="break-words px-3 py-2.5 [overflow-wrap:anywhere] sm:max-w-80">
                          <span className={done ? "line-through" : "font-medium"}>{task.text}</span>
                          <span className={cn("block text-xs text-muted-foreground sm:hidden", meta.late && "font-medium text-red-600", meta.soon && "text-amber-700")}>
                            {meta.text}
                          </span>
                          {done || task.assigneeName ? (
                            <span className="block text-xs text-muted-foreground sm:hidden">
                              {[done && task.dueOn ? `срок ${dayMonth(task.dueOn, data.today)}` : null, `поставил(а): ${task.createdByName}`].filter(Boolean).join(" · ")}
                            </span>
                          ) : null}
                        </td>
                        <td className={cn("hidden whitespace-nowrap px-3 py-2.5 tabular-nums sm:table-cell", late && "font-medium text-red-600")}>
                          {task.dueOn ? dayMonth(task.dueOn, data.today) : "—"}
                        </td>
                        <td className="hidden px-3 py-2.5 sm:table-cell">{task.createdByName}</td>
                        <td className="hidden px-3 py-2.5 sm:table-cell">
                          {done ? (
                            <>
                              {task.doneAt ? dayMonth(localDay(task.doneAt), data.today) : "да"}
                              {task.doneByName ? <span className="block text-xs">{task.doneByName}</span> : null}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        {canManage ? (
                          <td className="px-2 py-2">
                            <TaskDelete onClick={() => removeTask(task)} disabled={task.id in changes} />
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>

        <div className="grid content-start gap-3">
          {data.isRetail ? (
            <Card className="p-4 text-sm">
              <h3 className="mb-2 text-sm font-semibold">Системная карточка</h3>
              <p className="text-muted-foreground">
                Сюда попадают продажи без имени и телефона. Карточку нельзя изменить. Чтобы покупка попала к конкретному клиенту, укажите его
                телефон на кассе или в заказе.
              </p>
            </Card>
          ) : (
            <>
              <Card className="p-4 text-sm">
                <h3 className="mb-2 flex items-center text-sm font-semibold">
                  Контакты
                  <span className="flex-1" />
                  {canManage ? (
                    <button type="button" onClick={() => setEditing(true)} className="text-xs font-medium text-primary hover:underline">
                      Изменить
                    </button>
                  ) : null}
                </h3>
                <dl>
                  <ContactRow label="Телефон">
                    {data.phone ? (
                      <>
                        <a href={`tel:${data.phone}`} className="font-semibold tabular-nums hover:text-primary">
                          {formatPhone(data.phone)}
                        </a>
                        {whatsapp ? (
                          <a href={whatsapp} target="_blank" rel="noreferrer" className="block text-xs text-green-700 hover:underline">
                            написать в WhatsApp
                          </a>
                        ) : null}
                      </>
                    ) : null}
                  </ContactRow>
                  <ContactRow label="Instagram">
                    {data.instagram ? (
                      <a
                        href={`https://instagram.com/${encodeURIComponent(data.instagram)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold hover:text-primary"
                      >
                        @{data.instagram}
                      </a>
                    ) : null}
                  </ContactRow>
                  <ContactRow label="Telegram">
                    {data.telegram ? (
                      <a href={`https://t.me/${encodeURIComponent(data.telegram)}`} target="_blank" rel="noreferrer" className="font-semibold hover:text-primary">
                        @{data.telegram}
                      </a>
                    ) : null}
                  </ContactRow>
                  <ContactRow label="День рождения">{data.birthday ? <b className="font-semibold">{dayLong(data.birthday)}</b> : null}</ContactRow>
                  <ContactRow label="Откуда">{data.source ? CUSTOMER_SOURCE_LABELS[data.source] : null}</ContactRow>
                  <ContactRow label="Адреса">
                    {data.addresses.length > 0 ? (
                      <ul className="space-y-1">
                        {data.addresses.map((address) => (
                          <li key={address.id} className="break-words">
                            {address.address}
                            {address.label ? <span className="text-xs text-muted-foreground"> — {address.label}</span> : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </ContactRow>
                  <ContactRow label="Менеджер">
                    {data.managerName ? (
                      <span className="inline-flex items-center gap-1.5">
                        <CustomerAvatar name={data.managerName} seed={data.managerName} size="xs" />
                        {data.managerName}
                      </span>
                    ) : null}
                  </ContactRow>
                </dl>
              </Card>

              <Card className="p-4">
                <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  Задачи
                  {openTasks.length > 0 ? <span className="text-xs font-normal text-muted-foreground">{openTasks.length}</span> : null}
                  <span className="flex-1" />
                  {canManage && !adding ? (
                    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setAdding(true)}>
                      <Plus />
                      Задача
                    </Button>
                  ) : null}
                </h3>
                {panelTasks.length === 0 && !adding ? (
                  <p className="text-sm text-muted-foreground">
                    {canManage ? "Задач нет. Например: «позвонить, когда привезут товар»." : "Задач нет."}
                  </p>
                ) : null}
                {panelTasks.map((task) => (
                  <TaskItem
                    key={task.id}
                    task={task}
                    done={isDone(task)}
                    today={data.today}
                    canManage={canManage}
                    busy={task.id in changes}
                    onToggle={() => toggleTask(task)}
                    onDelete={() => removeTask(task)}
                  />
                ))}
                {doneTasks.length > 2 ? (
                  <button type="button" onClick={() => setTab("tasks")} className="mt-1 text-xs font-medium text-primary hover:underline">
                    Все задачи ({tasks.length}) →
                  </button>
                ) : null}
                {adding ? (
                  <AddTaskForm
                    customerId={data.id}
                    today={data.today}
                    onCancel={() => setAdding(false)}
                    onDone={() => {
                      setAdding(false);
                      refresh();
                    }}
                  />
                ) : null}
              </Card>

              <NotePanel customerId={data.id} note={data.note} canManage={canManage} />
            </>
          )}
        </div>
      </div>

      {editing ? (
        <CustomerDialog
          customer={data}
          managers={data.managers}
          onClose={() => setEditing(false)}
          onDone={(_, text) => {
            setEditing(false);
            setNotice({ tone: "ok", text });
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function ContactRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-t border-dashed py-2 first:border-t-0 first:pt-0">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1">{children ?? <span className="text-slate-300">—</span>}</dd>
    </div>
  );
}
