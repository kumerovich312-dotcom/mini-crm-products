"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AlertTriangle, Clock, LayoutGrid, List, Plus, Search, ShoppingBag, Store, Truck } from "lucide-react";

import { Notice, money } from "@/components/money/money-parts";
import { Avatar, ChannelIcon, PayState, STATUS_STYLE, StatusBadge, agoText, dateTime, reserveText } from "@/components/orders/order-parts";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { setOrderStatus } from "@/modules/orders/orders.actions";
import { CHANNEL_LABELS, ONLINE_CHANNELS, STATUS_LABELS, type OrderCardRow, type OrderStatus, type OrdersBoardData } from "@/modules/orders/types";

const LIST_STATUSES: Array<{ value: string; label: string }> = [
  { value: "", label: "Все статусы" },
  { value: "active", label: "В работе" },
  { value: "unpaid", label: "Не оплачены" },
  ...(["new", "confirmed", "packed", "shipped", "handed", "done", "cancelled"] as OrderStatus[]).map((status) => ({ value: status, label: STATUS_LABELS[status] })),
];

function piecesWord(count: number) {
  const tail = count % 100;
  if (tail >= 11 && tail <= 14) return "товаров";
  if (count % 10 === 1) return "товар";
  if ([2, 3, 4].includes(count % 10)) return "товара";
  return "товаров";
}

function ordersWord(count: number) {
  const tail = count % 100;
  if (tail >= 11 && tail <= 14) return "заказов";
  if (count % 10 === 1) return "заказ";
  if ([2, 3, 4].includes(count % 10)) return "заказа";
  return "заказов";
}

export function OrdersBoard({ data }: { data: OrdersBoardData }) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState(data.filters.query);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [dragging, setDragging] = useState<OrderCardRow | null>(null);
  const [over, setOver] = useState<OrderStatus | null>(null);
  const [pending, startTransition] = useTransition();
  const canMove = data.rights.manage || data.rights.ship;

  const go = (changes: Record<string, string | number | null>) => {
    const params = new URLSearchParams();
    const next: Record<string, string | number | null> = {
      view: data.view,
      q: data.filters.query,
      channel: data.filters.channel,
      manager: data.filters.manager,
      status: data.filters.status,
      ...changes,
    };
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === "" || (key === "view" && value === "board") || (key === "page" && Number(value) === 1)) continue;
      params.set(key, String(value));
    }
    const search = params.toString();
    startTransition(() => router.replace(search ? `${pathname}?${search}` : pathname));
  };

  useEffect(() => {
    if (query === data.filters.query) return;
    const timer = window.setTimeout(() => go({ q: query, page: null }), 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const move = async (row: OrderCardRow, status: OrderStatus) => {
    if (row.status === status || (status === "handed" && row.status === "done")) return;
    const result = await setOrderStatus(row.id, status);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.error });
      return;
    }
    setNotice({ tone: "ok", text: `Заказ № ${row.number}: ${STATUS_LABELS[row.status]} → ${STATUS_LABELS[status]}` });
    router.refresh();
  };

  const summary = data.summary;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Заказы"
        description="Онлайн-заказы менеджеров: WhatsApp, Instagram, Telegram, телефон, сайт. Продажи в магазинах делаются в кассе — их видно в «Продажи магазинов»."
        hint={
          <p>
            Колонки — статусы: карточку перетаскивают дальше. Новый заказ держит товар 24 часа; подтверждённый — пока товар не уйдёт. При
            «Отправлен» или «Выдан» товар списывается со склада.
          </p>
        }
        action={
          <>
            <div className="inline-flex rounded-lg border bg-slate-50 p-1">
              {(["board", "list"] as const).map((view) => (
                <button
                  key={view}
                  type="button"
                  onClick={() => go({ view, page: null })}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-sm transition-colors",
                    data.view === view ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {view === "board" ? <LayoutGrid className="size-4" /> : <List className="size-4" />}
                  {view === "board" ? "Доска" : "Список"}
                </button>
              ))}
            </div>
            {data.rights.manage ? (
              <Button asChild>
                <Link href="/dashboard/orders/new">
                  <Plus />
                  Заказ
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-auto sm:min-w-56 sm:flex-1 sm:basis-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Номер, клиент, телефон" className="pl-9" />
        </div>
        {/* On a phone the selects sit two per row at equal width; from sm they are plain items of the toolbar. */}
        <div className="grid w-full grid-cols-2 gap-2 sm:contents">
          <select value={data.filters.channel} onChange={(event) => go({ channel: event.target.value, page: null })} className={cn(selectClassName, "pr-2 sm:w-44 sm:pr-8")} aria-label="Канал">
            <option value="">Все каналы</option>
            {ONLINE_CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {CHANNEL_LABELS[channel]}
              </option>
            ))}
          </select>
          <select value={data.filters.manager} onChange={(event) => go({ manager: event.target.value, page: null })} className={cn(selectClassName, "pr-2 sm:w-48 sm:pr-8")} aria-label="Менеджер">
            <option value="">Все менеджеры</option>
            {data.managers.map((manager) => (
              <option key={manager.id} value={manager.id}>
                {manager.name}
              </option>
            ))}
            <option value="none">Без менеджера</option>
          </select>
          {data.view === "list" ? (
            <select value={data.filters.status} onChange={(event) => go({ status: event.target.value, page: null })} className={cn(selectClassName, "col-span-2 sm:w-44")} aria-label="Статус">
              {LIST_STATUSES.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border bg-white px-4 py-2.5 text-sm shadow-sm">
        <span>
          Сегодня:{" "}
          <b>
            {summary.today} {ordersWord(summary.today)} на {money(summary.todaySum)}
          </b>
        </span>
        <span className={summary.waiting > 0 ? "text-amber-700" : "text-muted-foreground"}>
          ждут подтверждения: <b>{summary.waiting}</b>
        </span>
        <span>
          не оплачено: <b>{money(summary.unpaid)}</b>
        </span>
        <span>
          в резерве:{" "}
          <b>
            {money(summary.reserved)} {piecesWord(Math.round(summary.reserved))}
          </b>
        </span>
        <Link href="/dashboard/sales" className="ml-auto inline-flex items-center gap-1 text-muted-foreground hover:text-primary">
          <Store className="size-4" />
          Продажи в магазинах — в «Продажи магазинов»
        </Link>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      {data.view === "board" ? (
        // Below 1440 px five columns are too narrow to read a card: the columns keep a readable width and the strip
        // scrolls sideways inside itself (column by column on a phone), with the next column peeking in.
        <div
          className={cn(
            "-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:snap-none md:-mx-6 md:scroll-px-6 md:px-6 lg:mx-0 lg:px-0 min-[1440px]:overflow-visible min-[1440px]:pb-0",
            pending && "opacity-70",
          )}
        >
          {data.columns.map((column) => (
            <div
              key={column.status}
              onDragOver={(event) => {
                if (!dragging) return;
                event.preventDefault();
                setOver(column.status);
              }}
              onDragLeave={() => setOver((current) => (current === column.status ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                const row = dragging;
                setDragging(null);
                setOver(null);
                if (row) void move(row, column.status);
              }}
              className={cn(
                "min-h-40 shrink-0 snap-start rounded-xl border bg-slate-50/80 p-2 transition-colors sm:w-64 xl:w-56 min-[1440px]:w-auto min-[1440px]:min-w-0 min-[1440px]:flex-1 min-[1440px]:basis-0",
                // On a phone an empty column is half as wide, so the next one with orders is already in view.
                column.count === 0 ? "w-[45%]" : "w-[84%]",
                over === column.status && dragging && dragging.status !== column.status ? "border-primary bg-primary/5" : "border-slate-200",
              )}
            >
              <div className="flex items-center gap-2 px-1.5 pb-2 pt-1">
                <span className={cn("size-2 rounded-full", STATUS_STYLE[column.status].dot)} />
                <span className="text-sm font-semibold">{column.label}</span>
                <span className="rounded-full bg-white px-1.5 text-xs font-semibold text-muted-foreground ring-1 ring-slate-200">{column.count}</span>
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">{money(column.sum)}</span>
              </div>
              <div className="space-y-2">
                {column.rows.map((row) => (
                  <OrderTile
                    key={row.id}
                    row={row}
                    draggable={canMove}
                    onDragStart={() => setDragging(row)}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
                {column.count > column.rows.length ? (
                  <button
                    type="button"
                    onClick={() => go({ view: "list", status: column.status === "handed" ? "handed" : column.status, page: null })}
                    className="w-full rounded-lg py-1.5 text-xs font-medium text-primary hover:bg-white"
                  >
                    + ещё {column.count - column.rows.length}
                  </button>
                ) : null}
                {column.count === 0 ? <p className="px-2 py-6 text-center text-xs text-muted-foreground">Пусто</p> : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <OrdersTable data={data} onPage={(page) => go({ page })} />
      )}
    </div>
  );
}

function OrderTile({
  row,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  row: OrderCardRow;
  draggable: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  return (
    <Link
      href={`/dashboard/orders/${row.id}`}
      draggable={draggable}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", row.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className="block rounded-lg border border-slate-200 bg-white p-2.5 text-sm shadow-sm transition-shadow hover:border-primary/40 hover:shadow-md"
    >
      <div className="flex items-center gap-1.5">
        <ChannelIcon channel={row.channel} />
        <b>№ {row.number}</b>
        <span className="ml-auto text-xs text-muted-foreground">{agoText(row.createdAt)}</span>
      </div>
      <div className="mt-1 truncate font-medium">
        {row.customerName}
        {row.customerVip ? <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-700">VIP</span> : null}
      </div>
      <div className="line-clamp-2 text-xs text-muted-foreground">{row.items}</div>
      {row.reserveUntil ? (
        <div className="mt-1 inline-flex items-center gap-1 text-xs text-amber-700">
          <Clock className="size-3" />
          {reserveText(row.reserveUntil)}
        </div>
      ) : null}
      {row.short > 0 ? (
        <div className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-red-600">
          <AlertTriangle className="size-3" />
          не хватает {row.short} шт
        </div>
      ) : null}
      <div className="mt-1.5 flex items-center gap-2">
        <b className="tabular-nums">{money(row.total)}</b>
        <span className="ml-auto">
          <PayState total={row.total} paid={row.paid} due={row.due} payTerm={row.payTerm} />
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5 border-t pt-1.5 text-xs text-muted-foreground">
        {row.delivery === "pickup" ? <Store className="size-3.5 shrink-0" /> : <Truck className="size-3.5 shrink-0" />}
        <span className="truncate">{row.deliveryText || "—"}</span>
        <span className="ml-auto">{row.managerName ? <Avatar name={row.managerName} size="sm" /> : null}</span>
      </div>
    </Link>
  );
}

function OrdersTable({ data, onPage }: { data: OrdersBoardData; onPage: (page: number) => void }) {
  const router = useRouter();
  const { rows, total, page, pageSize } = data.list;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        {/*
          Nine columns do not fit beside the menu, so a column shows only where there is room for it, and what it held
          moves into a second line of a cell that stays: the date under the number (below xl), the goods under the
          client (below 1440 px), the delivery under the goods (below 1700 px). A phone keeps the order and its sum.
          One cell (the client, from 1440 px the goods) takes the spare width and cuts its text, so the table always fits.
        */}
        <table className="w-full text-sm">
          <thead>
            <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2.5">№</th>
              <th className="hidden px-3 py-2.5 xl:table-cell">Когда</th>
              <th className="hidden px-3 py-2.5 sm:table-cell">Клиент</th>
              <th className="hidden px-3 py-2.5 min-[1440px]:table-cell">Товары</th>
              <th className="px-3 py-2.5 text-right">Сумма, {data.unit}</th>
              <th className="hidden px-3 py-2.5 sm:table-cell">Оплата</th>
              <th className="hidden px-3 py-2.5 sm:table-cell">Статус</th>
              <th className="hidden px-3 py-2.5 min-[1700px]:table-cell">Доставка</th>
              <th className="hidden px-3 py-2.5 lg:table-cell">Менеджер</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-12 text-center text-muted-foreground">
                  <ShoppingBag className="mx-auto mb-2 size-8 text-slate-300" />
                  Заказов не нашли.
                </td>
              </tr>
            ) : null}
            {rows.map((row) => (
              <tr key={row.id} className="cursor-pointer border-b last:border-b-0 hover:bg-slate-50" onClick={() => router.push(`/dashboard/orders/${row.id}`)}>
                {/* w-full + max-w-0: on a phone this cell takes what the sum leaves and its lines are cut with «…». */}
                <td className="w-full max-w-0 px-3 py-2.5 sm:w-auto sm:max-w-none sm:whitespace-nowrap">
                  <span className="flex items-center gap-1.5 whitespace-nowrap">
                    <ChannelIcon channel={row.channel} />
                    <Link href={`/dashboard/orders/${row.id}`} onClick={(event) => event.stopPropagation()} className="font-semibold hover:text-primary">
                      № {row.number}
                    </Link>
                    <span className="truncate text-xs text-muted-foreground sm:hidden">{dateTime(row.createdAt)}</span>
                  </span>
                  <span className="mt-0.5 block truncate font-medium sm:hidden">{row.customerName}</span>
                  {row.status !== "cancelled" ? (
                    <span className="mt-1 block sm:hidden">
                      <PayState total={row.total} paid={row.paid} due={row.due} payTerm={row.payTerm} />
                    </span>
                  ) : null}
                  <span className="hidden text-xs font-normal text-muted-foreground sm:block xl:hidden">{dateTime(row.createdAt)}</span>
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2.5 text-muted-foreground xl:table-cell">{dateTime(row.createdAt)}</td>
                <td className="hidden w-full max-w-0 px-3 py-2.5 sm:table-cell min-[1440px]:w-auto min-[1440px]:max-w-48">
                  <span className="block truncate font-medium">{row.customerName}</span>
                  <span className="block truncate text-xs text-muted-foreground min-[1440px]:hidden">{row.items}</span>
                </td>
                <td className="hidden w-full max-w-0 px-3 py-2.5 text-muted-foreground min-[1440px]:table-cell">
                  <span className="block truncate">{row.items}</span>
                  {row.deliveryText ? <span className="block truncate text-xs min-[1700px]:hidden">{row.deliveryText}</span> : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(row.total)}
                  <span className="mt-1 block sm:hidden">
                    <StatusBadge status={row.status} />
                  </span>
                </td>
                <td className="hidden px-3 py-2.5 sm:table-cell">
                  <PayState total={row.total} paid={row.paid} due={row.due} payTerm={row.payTerm} cancelled={row.status === "cancelled"} />
                </td>
                <td className="hidden px-3 py-2.5 sm:table-cell">
                  <StatusBadge status={row.status} />
                </td>
                <td className="hidden max-w-52 truncate px-3 py-2.5 text-muted-foreground min-[1700px]:table-cell">{row.deliveryText || "—"}</td>
                <td className="hidden max-w-44 whitespace-nowrap px-3 py-2.5 lg:table-cell">
                  {row.managerName ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Avatar name={row.managerName} size="sm" />
                      <span className="truncate">{row.managerName}</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <div className="flex items-center justify-between border-t px-3 py-2 text-sm text-muted-foreground">
          <span>
            Страница {page} из {pages} · всего {total}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
              Назад
            </Button>
            <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
              Дальше
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
