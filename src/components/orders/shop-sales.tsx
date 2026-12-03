"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Clock, Receipt, Store, TriangleAlert, WifiOff } from "lucide-react";

import { TIME_ZONE, dayMonth, money, timeOf } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { selectClassName } from "@/components/ui/select-style";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { FlagKind, ShopSaleRow, ShopSalesData } from "@/modules/orders/types";

type Period = ShopSalesData["period"];

const PERIODS: Array<{ id: Period; label: string; text: string }> = [
  { id: "today", label: "Сегодня", text: "за сегодня" },
  { id: "yesterday", label: "Вчера", text: "за вчера" },
  { id: "week", label: "Неделя", text: "за 7 дней" },
  { id: "month", label: "Месяц", text: "с начала месяца" },
];

const FLAG_LABELS: Record<FlagKind, string> = {
  oversold: "продано в минус",
  renumbered: "новый номер",
  big_discount: "большая скидка",
  debt_retail: "долг без имени",
  unknown_customer: "клиент не найден",
};

/** A receipt that reached the system later than this after it was made — «пришёл в 14:20». */
const LATE_MS = 2 * 60_000;

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** "2026-12-03" of a moment, in the shop's time. */
const dayOf = (iso: string) => dayFormat.format(new Date(iso));

/** «14:05» today, «02.12 14:05» on another day. */
function moment(iso: string, today: string) {
  const day = dayOf(iso);
  return day === today ? timeOf(iso) : `${dayMonth(day, today)} ${timeOf(iso)}`;
}

/** «Наличные 1650, MKassa 500.5» → «Наличные 1 650, MKassa 500,5». */
function paymentsText(value: string) {
  if (!value) return "";
  return value
    .split(", ")
    .map((part) => {
      const match = /^(.*\S)\s+(\d+(?:\.\d*)?)$/.exec(part);
      return match ? `${match[1]} ${money(Number(match[2].replace(/\.$/, "")))}` : part;
    })
    .join(", ");
}

export function ShopSales({ data, today }: { data: ShopSalesData; today: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const period = PERIODS.find((item) => item.id === data.period) ?? PERIODS[0];
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const { summary } = data;

  function setParam(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    router.push(`${pathname}${next.size ? `?${next}` : ""}`);
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Продажи магазинов"
        description="Чеки всех касс: кто продал, кому, как оплатили и когда чек дошёл до системы."
        hint={
          <p>
            Здесь только смотрят: продают и делают возвраты в приложении кассы. Касса работает и без интернета — её чеки приходят, когда
            появляется связь. Нажмите на чек, чтобы открыть его карточку.
          </p>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border bg-white p-1 shadow-sm">
          {PERIODS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setParam({ period: item.id === "today" ? null : item.id })}
              className={cn(
                "rounded-md px-3 py-1 text-sm transition-colors",
                data.period === item.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <select
          className={cn(selectClassName, "w-64")}
          value={data.register}
          onChange={(event) => setParam({ register: event.target.value || null })}
          aria-label="Касса"
        >
          <option value="">Все точки и кассы</option>
          {data.registers.map((register) => (
            <option key={register.id} value={register.id}>
              {register.name} · {register.pointName}
            </option>
          ))}
        </select>
      </div>

      {data.offline.length > 0 ? (
        <div role="status" className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="min-w-0 space-y-0.5">
            {data.offline.map((till) => (
              <p key={till.name}>
                <b className="font-semibold">{till.name}</b> — без связи{till.lastSeenAt ? ` с ${moment(till.lastSeenAt, today)}` : ""}
              </p>
            ))}
            <p className="text-xs text-amber-800/80">
              Чеки, пробитые без связи, придут сами, когда связь вернётся. До этого их нет ни в списке, ни в итогах.
            </p>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        <Tile
          label="Выручка"
          value={money(summary.revenue)}
          note={summary.returned > 0 ? "за вычетом возвратов" : period.text}
          className="border-primary/30 bg-primary/5"
        />
        <Tile label="Чеков" value={String(summary.count)} note={period.text} />
        <Tile label="Средний чек" value={money(summary.average)} note={`${data.unit} на один чек`} />
        <Tile label="Наличные" value={money(summary.cash)} note="в кассах точек" />
        <Tile label="Безнал" value={money(summary.cashless)} note="карта, переводы" />
        <Tile label="В долг" value={money(summary.debt)} note="не оплачено" tone={summary.debt > 0 ? "text-red-600" : undefined} />
        <Tile label="Возвраты" value={money(summary.returned)} note="товар вернули" tone={summary.returned > 0 ? "text-amber-700" : undefined} />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Время</th>
                <th className="px-3 py-2.5">№ чека</th>
                <th className="px-3 py-2.5">Точка, касса</th>
                <th className="px-3 py-2.5">Продавец</th>
                <th className="px-3 py-2.5">Клиент</th>
                <th className="px-3 py-2.5 text-right">Сумма, {data.unit}</th>
                <th className="px-3 py-2.5">Оплата</th>
                <th className="px-3 py-2.5 text-right">Долг</th>
                <th className="px-3 py-2.5 text-right">Возврат</th>
                <th className="px-3 py-2.5">Отметки</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-12 text-center text-muted-foreground">
                    {data.registers.length === 0 ? (
                      <Store className="mx-auto mb-2 size-8 text-slate-300" />
                    ) : (
                      <Receipt className="mx-auto mb-2 size-8 text-slate-300" />
                    )}
                    {data.registers.length === 0
                      ? "Касс пока нет. Их добавляют в «Настройки → Кассы» или прямо в приложении кассы."
                      : `Продаж ${period.text} нет.`}
                  </td>
                </tr>
              ) : null}
              {data.rows.map((row) => (
                <SaleLine key={row.id} row={row} today={today} onOpen={() => router.push(`/dashboard/orders/${row.id}`)} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t bg-slate-50/60 px-4 py-3 text-sm">
          <span className="text-muted-foreground">Только просмотр: продают и делают возвраты в приложении кассы.</span>
          {pages > 1 ? (
            <span className="ml-auto flex items-center gap-2 text-muted-foreground">
              <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setParam({ page: String(data.page - 1) })}>
                Назад
              </Button>
              {data.page} из {pages}
              <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setParam({ page: String(data.page + 1) })}>
                Дальше
              </Button>
            </span>
          ) : null}
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">
        Период — по времени, когда чек пробили на кассе. «Пришёл в …» — касса была без связи, и чек дошёл до системы позже.
      </p>
    </div>
  );
}

function Tile({ label, value, note, tone, className }: { label: string; value: string; note: string; tone?: string; className?: string }) {
  return (
    <Card className={cn("p-3.5", className)}>
      <small className="text-xs text-muted-foreground">{label}</small>
      <b className={cn("block text-xl font-semibold tabular-nums", tone)}>{value}</b>
      <span className="block truncate text-xs text-muted-foreground">{note}</span>
    </Card>
  );
}

function SaleLine({ row, today, onOpen }: { row: ShopSaleRow; today: string; onOpen: () => void }) {
  const href = `/dashboard/orders/${row.id}`;
  const late = row.syncedAt !== null && Date.parse(row.syncedAt) - Date.parse(row.createdAt) > LATE_MS;
  const payments = paymentsText(row.payments);
  return (
    <tr
      className={cn("cursor-pointer border-b align-top last:border-b-0 hover:bg-slate-50", row.flags.length > 0 && "bg-amber-50/40")}
      onClick={onOpen}
    >
      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
        {moment(row.createdAt, today)}
        {late && row.syncedAt ? (
          <span className="mt-0.5 flex items-center gap-1 text-xs text-amber-700">
            <Clock className="size-3" />
            пришёл в {moment(row.syncedAt, dayOf(row.createdAt))}
          </span>
        ) : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <Link href={href} onClick={(event) => event.stopPropagation()} className="font-mono text-xs font-semibold text-primary hover:underline">
          {row.number}
        </Link>
      </td>
      <td className="max-w-52 px-3 py-2.5">
        <span className="block truncate">{row.pointName}</span>
        <span className="block truncate text-xs text-muted-foreground">{row.registerName}</span>
      </td>
      <td className="max-w-40 truncate px-3 py-2.5">{row.sellerName ?? <span className="text-muted-foreground">—</span>}</td>
      <td className="max-w-52 truncate px-3 py-2.5">
        {row.customerRetail ? (
          <span className="text-muted-foreground">{row.customerName}</span>
        ) : (
          <Link
            href={`/dashboard/clients/${row.customerId}`}
            onClick={(event) => event.stopPropagation()}
            className="font-medium hover:text-primary hover:underline"
          >
            {row.customerName}
          </Link>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{money(row.total)}</td>
      <td className="max-w-56 px-3 py-2.5">
        {payments ? <span className="line-clamp-2">{payments}</span> : <span className="text-muted-foreground">—</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
        {row.due > 0 ? <b className="font-semibold text-red-600">{money(row.due)}</b> : <span className="text-slate-300">—</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
        {row.returned > 0 ? <span className="text-amber-700">−{money(row.returned)}</span> : <span className="text-slate-300">—</span>}
      </td>
      <td className="px-3 py-2.5">
        <div className="flex max-w-56 flex-wrap gap-1">
          {row.flags.map((flag, index) => (
            <Tooltip key={`${flag.kind}-${index}`}>
              <TooltipTrigger asChild>
                <span
                  className="inline-flex cursor-default items-center gap-1 whitespace-nowrap rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800"
                  onClick={(event) => event.stopPropagation()}
                >
                  <TriangleAlert className="size-3" />
                  {FLAG_LABELS[flag.kind as FlagKind] ?? "отметка"}
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-72">{flag.text}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </td>
    </tr>
  );
}
