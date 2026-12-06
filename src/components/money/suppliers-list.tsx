"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Search, Truck } from "lucide-react";

import { Notice, dayMonth, money } from "@/components/money/money-parts";
import { SupplierFormDialog, SupplierPayDialog } from "@/components/money/supplier-dialogs";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { SupplierRow, SuppliersPageData } from "@/modules/money/types";

type Filter = "debt" | "all" | "archive";

/** «до 08.12 · 78 000», «просрочено 2 дня · 40 000». */
export function dueText(row: SupplierRow, today: string) {
  if (row.debt <= 0) return null;
  if (row.overdue > 0) {
    const days = row.lateDays;
    const word = days % 10 === 1 && days % 100 !== 11 ? "день" : [2, 3, 4].includes(days % 10) && ![12, 13, 14].includes(days % 100) ? "дня" : "дней";
    return { text: `просрочено${days > 0 ? ` ${days} ${word}` : ""} · ${money(row.overdue)}`, late: true };
  }
  if (row.nextDue) return { text: `до ${dayMonth(row.nextDue.date, today)} · ${money(row.nextDue.amount)}`, late: false };
  return null;
}

export function SuppliersList({ data, openNew }: { data: SuppliersPageData; openNew?: boolean }) {
  const router = useRouter();
  const unit = currencyLabel(data.currency);
  const withDebt = data.rows.filter((row) => row.debt > 0 && !row.archived);
  const [filter, setFilter] = useState<Filter>(withDebt.length > 0 ? "debt" : "all");
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<{ type: "new" } | { type: "pay"; row: SupplierRow } | null>(openNew && data.rights.manage ? { type: "new" } : null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const totalDebt = withDebt.reduce((total, row) => total + row.debt, 0);
  const archived = data.rows.filter((row) => row.archived).length;

  const rows = useMemo(() => {
    const text = query.trim().toLowerCase();
    const digits = text.replace(/\D/g, "");
    return data.rows.filter((row) => {
      if (filter === "debt" && !(row.debt > 0 && !row.archived)) return false;
      if (filter === "all" && row.archived) return false;
      if (filter === "archive" && !row.archived) return false;
      if (!text) return true;
      return row.name.toLowerCase().includes(text) || (digits.length >= 3 && (row.phone ?? "").replace(/\D/g, "").includes(digits));
    });
  }, [data.rows, filter, query]);

  const tabs: Array<{ id: Filter; label: string; count: number }> = [
    { id: "debt", label: "С долгом", count: withDebt.length },
    { id: "all", label: "Все", count: data.rows.length - archived },
    ...(archived > 0 ? [{ id: "archive" as const, label: "Архив", count: archived }] : []),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Поставщики"
        badge={
          totalDebt > 0 ? (
            <span className="text-sm text-muted-foreground">
              должны <b className="text-red-600">{money(totalDebt)} {unit}</b>
            </span>
          ) : null
        }
        description="Долг считается сам: проведённая приёмка — долг растёт, оплата и возврат поставщику — уменьшается."
        hint={<p>С отсрочкой видно, когда платить и что просрочено. Оплата по приёмке закрывает её, остальные деньги — самые старые долги.</p>}
        action={
          data.rights.manage ? (
            <Button onClick={() => setDialog({ type: "new" })}>
              <Plus />
              Добавить поставщика
            </Button>
          ) : null
        }
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          {/* A phone: the tabs take the whole row, like the search under them. */}
          <div className="flex w-full rounded-lg border bg-slate-50 p-1 sm:inline-flex sm:w-auto">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors sm:flex-none sm:py-1",
                  filter === tab.id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label} <span className="text-xs font-normal text-muted-foreground">{tab.count}</span>
              </button>
            ))}
          </div>
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Название или телефон" className="pl-9" />
          </div>
        </div>
        {/* A phone shows who and the debt, and the row opens the card with «Оплатить»; the button comes at 640,
            «Приёмки» at 768, the two totals at 1024. */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Поставщик</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Приёмки</th>
                <th className="hidden px-3 py-2.5 text-right lg:table-cell">Получено товара</th>
                <th className="hidden px-3 py-2.5 text-right lg:table-cell">Оплачено</th>
                <th className="px-3 py-2.5 text-right">Долг, {unit}</th>
                <th className="hidden w-32 px-3 py-2.5 sm:table-cell" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                    <Truck className="mx-auto mb-2 size-8 text-slate-300" />
                    {data.rows.length === 0
                      ? "Поставщиков пока нет. Они появляются сами из приёмок — или добавьте вручную."
                      : filter === "debt"
                        ? "Долгов нет — всем поставщикам заплачено."
                        : "Никого не нашли."}
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => {
                const due = dueText(row, data.today);
                const href = `/dashboard/suppliers/${row.id}`;
                return (
                  <tr key={row.id} className="cursor-pointer border-b last:border-b-0 hover:bg-slate-50" onClick={() => router.push(href)}>
                    <td className="max-w-80 px-3 py-2.5">
                      <Link href={href} onClick={(event) => event.stopPropagation()} className="line-clamp-2 font-semibold [overflow-wrap:anywhere] hover:text-primary">
                        {row.name}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">{row.phone ?? "—"}</span>
                      <span className="block text-xs text-muted-foreground md:hidden">
                        приёмок: {row.receipts}
                        {row.lastReceiptOn ? ` · последняя ${dayMonth(row.lastReceiptOn, data.today)}` : ""}
                      </span>
                      <span className="block text-xs text-muted-foreground lg:hidden">
                        получено {money(row.received)} · оплачено {money(row.paid)}
                      </span>
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 md:table-cell">
                      {row.receipts}
                      {row.lastReceiptOn ? <span className="text-muted-foreground"> · последняя {dayMonth(row.lastReceiptOn, data.today)}</span> : null}
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums lg:table-cell">{money(row.received)}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums lg:table-cell">{money(row.paid)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      {row.debt > 0 ? (
                        <>
                          <b className="block font-semibold tabular-nums text-red-600">{money(row.debt)}</b>
                          {due ? <span className={cn("block text-xs", due.late ? "font-medium text-red-600" : "text-muted-foreground")}>{due.text}</span> : null}
                        </>
                      ) : row.debt < 0 ? (
                        <span className="text-xs text-emerald-700">должен нам {money(-row.debt)}</span>
                      ) : (
                        <span className="text-slate-300">0</span>
                      )}
                    </td>
                    <td className="hidden px-3 py-2.5 text-right sm:table-cell" onClick={(event) => event.stopPropagation()}>
                      {row.debt > 0 && data.rights.pay && !row.archived ? (
                        <Button size="sm" variant="outline" onClick={() => setDialog({ type: "pay", row })}>
                          Оплатить
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {dialog?.type === "new" ? (
        <SupplierFormDialog
          supplier={null}
          today={data.today}
          onClose={() => setDialog(null)}
          onDone={(id) => {
            setDialog(null);
            router.push(`/dashboard/suppliers/${id}`);
          }}
        />
      ) : null}
      {dialog?.type === "pay" ? (
        <SupplierPayDialog
          supplierId={dialog.row.id}
          currency={data.currency}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setNotice({ tone: "ok", text });
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
