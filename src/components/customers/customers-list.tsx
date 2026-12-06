"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Search, Users } from "lucide-react";

import { CustomerAvatar, SourceCell, SystemTag, VipTag, localDay, plural } from "@/components/customers/customer-parts";
import { CustomerDialog } from "@/components/customers/customer-dialog";
import { dayMonth, money } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatPhone } from "@/lib/phone";
import { cn } from "@/lib/utils";
import type { CustomerFilter, CustomerRow, CustomersPageData } from "@/modules/customers/types";

const BASE = "/dashboard/clients";

const TABS: Array<{ id: CustomerFilter; label: string }> = [
  { id: "all", label: "Все" },
  { id: "debt", label: "С долгом" },
  { id: "vip", label: "VIP" },
  { id: "tasks", label: "С задачами" },
];

function emptyText(filter: CustomerFilter, query: string) {
  if (query) return `Никого не нашли по «${query}». Проверьте имя или последние цифры телефона.`;
  if (filter === "debt") return "Никто не должен — все рассчитались.";
  if (filter === "vip") return "VIP-клиентов пока нет. Отметить VIP можно в карточке клиента.";
  if (filter === "tasks") return "Открытых задач нет.";
  return "Клиентов пока нет. Они появляются сами из продаж и заказов — или добавьте вручную.";
}

function DebtCell({ debt }: { debt: number }) {
  if (debt > 0) return <b className="font-semibold tabular-nums text-red-600">{money(debt)}</b>;
  if (debt < 0) return <span className="whitespace-nowrap text-xs font-medium text-emerald-700">переплата {money(-debt)}</span>;
  return <span className="text-slate-300">—</span>;
}

function LastCell({ row, today }: { row: CustomerRow; today: string }) {
  if (!row.lastAt) return <span className="text-slate-300">—</span>;
  const day = localDay(row.lastAt);
  const days = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  const ago = days <= 0 ? "сегодня" : days === 1 ? "вчера" : `${days} ${plural(days, "день", "дня", "дней")} назад`;
  return (
    <span className="whitespace-nowrap">
      <span className="block tabular-nums">{dayMonth(day, today)}</span>
      <span className={cn("block text-xs", days >= 60 ? "font-medium text-amber-600" : "text-muted-foreground")}>{ago}</span>
    </span>
  );
}

export function CustomersList({ data, query, filter, today }: { data: CustomersPageData; query: string; filter: CustomerFilter; today: string }) {
  const router = useRouter();
  const [search, setSearch] = useState(query);
  const [creating, setCreating] = useState(false);
  const [pending, startTransition] = useTransition();
  // The query this list last put into the address: a different one came from «Назад» in the browser.
  const pushed = useRef(query);

  function href(next: { q?: string; filter?: CustomerFilter; page?: number }) {
    const params = new URLSearchParams();
    const q = next.q ?? query;
    const f = next.filter ?? filter;
    if (q) params.set("q", q);
    if (f !== "all") params.set("filter", f);
    if (next.page && next.page > 1) params.set("page", String(next.page));
    const text = params.toString();
    return text ? `${BASE}?${text}` : BASE;
  }

  // Tabs and pages go into the history; the search box only replaces the address.
  function go(url: string) {
    startTransition(() => router.push(url, { scroll: false }));
  }

  useEffect(() => {
    if (query !== pushed.current) {
      pushed.current = query;
      setSearch(query);
    }
  }, [query]);

  useEffect(() => {
    const value = search.trim();
    if (value === pushed.current) return;
    const timer = setTimeout(() => {
      // A tab was clicked meanwhile: it already took this search along.
      if (value === pushed.current) return;
      pushed.current = value;
      const params = new URLSearchParams();
      if (value) params.set("q", value);
      if (filter !== "all") params.set("filter", filter);
      const text = params.toString();
      startTransition(() => router.replace(text ? `${BASE}?${text}` : BASE, { scroll: false }));
    }, 350);
    return () => clearTimeout(timer);
  }, [search, filter, router]);

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Клиенты"
        badge={
          data.totalDebt > 0 ? (
            <span className="text-sm text-muted-foreground">
              должны нам <b className="text-red-600">{money(data.totalDebt)} {data.unit}</b>
            </span>
          ) : null
        }
        description="Все покупатели: из магазина, WhatsApp, Instagram, Telegram, сайта и по телефону. Один телефон — один клиент."
        hint={
          <p>
            «Розничный покупатель» всегда первый: в нём продажи без имени и телефона. Покупки, сумма и долг считаются сами по чекам, заказам и
            оплатам.
          </p>
        }
        action={
          data.rights.manage ? (
            // Slimmer on a phone: it stays on the title's row instead of dropping to a row of its own.
            <Button onClick={() => setCreating(true)} className="max-sm:gap-1.5 max-sm:px-2.5">
              <Plus />
              Клиент
            </Button>
          ) : null
        }
      />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="inline-flex max-w-full overflow-x-auto rounded-lg border bg-slate-50 p-1">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  pushed.current = search.trim();
                  go(href({ filter: tab.id, q: search.trim() }));
                }}
                className={cn(
                  "shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-sm transition-colors sm:px-3",
                  filter === tab.id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label} <span className="text-xs font-normal tabular-nums text-muted-foreground">{data.counts[tab.id]}</span>
              </button>
            ))}
          </div>
          <div className="relative min-w-56 flex-1 basis-full sm:basis-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Имя или телефон"
              className="pl-9 pr-9"
              aria-label="Поиск клиента"
              maxLength={100}
            />
            {pending ? <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" /> : null}
          </div>
        </div>
        <div className={cn("overflow-x-auto transition-opacity", pending && "opacity-60")}>
          {/*
            A phone shows the client, the sum and the debt under it; columns come back as the window grows:
            «Покупок» and «Долг» from sm, «Последний раз» and «В работе» from md, «Откуда» from lg, «Менеджер» from 1440 px.
          */}
          <table className="w-full text-sm min-[1440px]:min-w-[1000px]">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Клиент</th>
                <th className="hidden px-3 py-2.5 lg:table-cell">Откуда</th>
                <th className="hidden px-3 py-2.5 text-right sm:table-cell">Покупок</th>
                <th className="px-3 py-2.5 text-right">Сумма, {data.unit}</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Последний раз</th>
                <th className="hidden px-3 py-2.5 text-right sm:table-cell">Долг, {data.unit}</th>
                <th className="hidden px-3 py-2.5 min-[1440px]:table-cell">Менеджер</th>
                <th className="hidden px-3 py-2.5 text-right md:table-cell" title="Заказы в работе">В работе</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-muted-foreground">
                    <Users className="mx-auto mb-2 size-8 text-slate-300" />
                    {emptyText(filter, query)}
                  </td>
                </tr>
              ) : null}
              {data.rows.map((row) => {
                const link = `${BASE}/${row.id}`;
                return (
                  <tr
                    key={row.id}
                    className={cn("cursor-pointer border-b last:border-b-0 hover:bg-slate-50", row.isRetail && "bg-slate-50/60")}
                    onClick={() => router.push(link)}
                  >
                    {/* w-full + max-w-0: below 1440 px this cell takes what the other columns leave, and long lines are cut inside it. */}
                    <td className="w-full max-w-0 px-3 py-2.5 min-[1440px]:w-auto min-[1440px]:max-w-80">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <CustomerAvatar name={row.name} seed={row.id} retail={row.isRetail} />
                        <div className="min-w-0">
                          {/* A tag that does not fit beside the name drops under it; the name itself wraps by words. */}
                          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                            <Link href={link} onClick={(event) => event.stopPropagation()} className="line-clamp-2 break-words font-semibold hover:text-primary">
                              {row.name}
                            </Link>
                            {row.vip ? <VipTag /> : null}
                            {row.isRetail ? <SystemTag /> : null}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {row.isRetail ? "продажи без имени и телефона" : row.phone ? formatPhone(row.phone) : "без телефона"}
                          </span>
                          {row.openOrders > 0 ? (
                            <span className="block text-xs font-medium text-blue-700 md:hidden">
                              в работе: {row.openOrders} {plural(row.openOrders, "заказ", "заказа", "заказов")}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="hidden px-3 py-2.5 lg:table-cell">
                      <SourceCell source={row.source} />
                    </td>
                    <td className="hidden px-3 py-2.5 text-right tabular-nums sm:table-cell">{row.purchases || <span className="text-slate-300">0</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      {row.spent ? money(row.spent) : <span className="text-slate-300">0</span>}
                      {row.debt > 0 ? (
                        <span className="block text-xs font-semibold text-red-600 sm:hidden">долг {money(row.debt)}</span>
                      ) : row.debt < 0 ? (
                        <span className="block text-xs font-medium text-emerald-700 sm:hidden">переплата {money(-row.debt)}</span>
                      ) : null}
                    </td>
                    <td className="hidden px-3 py-2.5 md:table-cell">
                      <LastCell row={row} today={today} />
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-right sm:table-cell">
                      <DebtCell debt={row.debt} />
                    </td>
                    <td className="hidden max-w-44 px-3 py-2.5 min-[1440px]:table-cell">
                      {row.managerName ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <CustomerAvatar name={row.managerName} seed={row.managerName} size="xs" />
                          <span className="truncate">{row.managerName}</span>
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="hidden px-3 py-2.5 text-right md:table-cell">
                      {row.openOrders > 0 ? (
                        <span className="inline-flex min-w-6 justify-center rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-blue-700">
                          {row.openOrders}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t bg-slate-50/60 px-4 py-3 text-sm">
          {data.counts.debt > 0 ? (
            <span>
              Должны нам: <b className="tabular-nums text-red-600">{money(data.totalDebt)}</b> {data.unit} у {data.counts.debt}{" "}
              {plural(data.counts.debt, "клиента", "клиентов", "клиентов")}
            </span>
          ) : (
            <span className="text-muted-foreground">Долгов у клиентов нет.</span>
          )}
          {pages > 1 ? (
            <span className="ml-auto flex items-center gap-2 text-muted-foreground">
              <span className="tabular-nums">
                {from}–{to} из {data.total}
              </span>
              <Button variant="outline" size="sm" disabled={data.page <= 1 || pending} onClick={() => go(href({ page: data.page - 1 }))}>
                Назад
              </Button>
              <Button variant="outline" size="sm" disabled={data.page >= pages || pending} onClick={() => go(href({ page: data.page + 1 }))}>
                Дальше
              </Button>
            </span>
          ) : data.total > 0 ? (
            <span className="ml-auto text-muted-foreground">
              {data.total} {plural(data.total, "клиент", "клиента", "клиентов")}
            </span>
          ) : null}
        </div>
      </Card>

      {creating ? (
        <CustomerDialog
          customer={null}
          onClose={() => setCreating(false)}
          onDone={(id) => {
            setCreating(false);
            router.push(`${BASE}/${id}`);
          }}
        />
      ) : null}
    </div>
  );
}
