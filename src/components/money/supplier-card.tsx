"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, ArrowDownLeft, ArrowUpRight, Loader2, MoreHorizontal, Pencil } from "lucide-react";

import { Notice, dayMonth, money } from "@/components/money/money-parts";
import { SupplierFormDialog, SupplierPayDialog } from "@/components/money/supplier-dialogs";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/stock/documents-list";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { setSupplierArchived } from "@/modules/money/suppliers.actions";
import { operationNumber, type SupplierCardData, type SupplierEvent } from "@/modules/money/types";

type Dialog = { type: "edit" } | { type: "pay"; mode: "pay" | "refund" } | null;

function days(count: number) {
  return count % 10 === 1 && count % 100 !== 11 ? "день" : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "дня" : "дней";
}

function EventWhat({ event, today }: { event: SupplierEvent; today: string }) {
  const title = event.documentId ? (
    <Link href={`/dashboard/stock/documents/${event.documentId}`} className="font-medium text-primary hover:underline">
      {event.label}
    </Link>
  ) : (
    <span className="font-medium">{event.label}</span>
  );
  let sub: React.ReactNode = null;
  if (event.type === "receipt" && event.dueOn) {
    const late = event.unpaid !== null && event.unpaid > 0 && event.dueOn < today;
    sub = (
      <span className={cn("block text-xs", late ? "font-medium text-red-600" : "text-muted-foreground")}>
        {event.unpaid === 0
          ? "оплачено"
          : `оплатить до ${dayMonth(event.dueOn, today)}${event.unpaid !== null && event.unpaid < event.change ? ` · не оплачено ${money(event.unpaid)}` : ""}`}
      </span>
    );
  } else if (event.type === "opening") {
    sub = <span className="block text-xs text-muted-foreground">был до начала учёта{event.unpaid === 0 ? " · оплачен" : ""}</span>;
  } else if (event.methodName || event.comment) {
    sub = (
      <span className="block text-xs text-muted-foreground">
        {[event.operationNumber !== null ? `№ ${operationNumber(event.operationNumber)}` : null, event.methodName, event.comment].filter(Boolean).join(" · ")}
      </span>
    );
  }
  return (
    <div className="min-w-0">
      {/* A phone has no «Дата» column: the day opens the line. */}
      <span className="mr-1.5 whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:hidden">{dayMonth(event.date, today)}</span>
      {title}
      {sub}
    </div>
  );
}

export function SupplierCardView({ data }: { data: SupplierCardData }) {
  const router = useRouter();
  const unit = currencyLabel(data.currency);
  const { supplier, summary } = data;
  const [tab, setTab] = useState<"events" | "documents">("events");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function done(text: string) {
    setDialog(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  }

  async function archive(value: boolean) {
    setBusy(true);
    const result = await setSupplierArchived(supplier.id, value);
    setBusy(false);
    if (!result.ok) return setNotice({ tone: "error", text: result.error });
    setNotice({ tone: "ok", text: value ? "Поставщик убран в архив." : "Поставщик возвращён из архива." });
    router.refresh();
  }

  const badge =
    summary.debt > 0 ? (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
        <span className="size-1.5 rounded-full bg-red-500" />
        Долг {money(summary.debt)} {unit}
      </span>
    ) : summary.debt < 0 ? (
      <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Должен нам {money(-summary.debt)} {unit}</span>
    ) : (
      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">Долга нет</span>
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title={supplier.name}
        back={{ href: "/dashboard/suppliers", label: "Поставщики" }}
        badge={
          <>
            {badge}
            {supplier.archived ? <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-500">В архиве</span> : null}
          </>
        }
        action={
          <>
            {data.rights.manage ? (
              <Button variant="outline" onClick={() => setDialog({ type: "edit" })}>
                <Pencil />
                Изменить
              </Button>
            ) : null}
            {data.rights.pay && !supplier.archived ? (
              <Button onClick={() => setDialog({ type: "pay", mode: "pay" })}>
                <ArrowUpRight />
                Оплатить
              </Button>
            ) : null}
            {data.rights.pay || data.rights.manage ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="Ещё действия" disabled={busy}>
                    {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  {data.rights.pay ? (
                    <DropdownMenuItem onSelect={() => setDialog({ type: "pay", mode: "refund" })}>
                      <ArrowDownLeft className="size-4" />
                      Поставщик вернул деньги
                    </DropdownMenuItem>
                  ) : null}
                  {data.rights.manage ? (
                    <DropdownMenuItem onSelect={() => archive(!supplier.archived)}>
                      {supplier.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                      {supplier.archived ? "Вернуть из архива" : "Убрать в архив"}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      {/* The side column stands beside the table only from 1280: narrower, the table needs the whole width. */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0 overflow-hidden">
          <div className="flex gap-1 border-b px-4">
            {(
              [
                ["events", "Расчёты", null],
                ["documents", "Приёмки и возвраты", data.documents.length],
              ] as const
            ).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={cn(
                  "-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
                  tab === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                {count !== null ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">{count}</span> : null}
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            {tab === "events" ? (
              // A phone: what happened (with the day), the sum and the debt after it; the two sum columns and
              // «Дата» come at 640. Below 1440 the long headers may take two lines when «Что» needs the width.
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground min-[1440px]:whitespace-nowrap">
                    <th className="hidden w-20 px-3 py-2.5 sm:table-cell">Дата</th>
                    <th className="px-3 py-2.5">Что</th>
                    <th className="px-2 py-2.5 text-right sm:hidden">Сумма</th>
                    <th className="hidden px-3 py-2.5 text-right sm:table-cell">Товар пришёл</th>
                    <th className="hidden px-3 py-2.5 text-right sm:table-cell">Оплатили, вернули</th>
                    <th className="px-3 py-2.5 text-right">Долг после</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                        Расчётов пока нет: долг появится с первой проведённой приёмкой.
                      </td>
                    </tr>
                  ) : null}
                  {data.events.map((event, index) => {
                    const goods = event.type === "receipt" || event.type === "opening";
                    return (
                      <tr key={event.key} className="border-b align-top last:border-b-0">
                        <td className="hidden whitespace-nowrap px-3 py-2.5 tabular-nums sm:table-cell">{dayMonth(event.date, data.today)}</td>
                        <td className="px-3 py-2.5">
                          <EventWhat event={event} today={data.today} />
                        </td>
                        {/* A phone: one sum column for both — goods as they are, money in its colour. */}
                        <td
                          className={cn(
                            "whitespace-nowrap px-2 py-2.5 text-right tabular-nums sm:hidden",
                            !goods && (event.change < 0 ? "text-emerald-700" : "text-red-600"),
                          )}
                        >
                          {event.change < 0 ? `−${money(-event.change)}` : `+${money(event.change)}`}
                        </td>
                        <td className="hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell">{goods ? `+${money(event.change)}` : ""}</td>
                        <td
                          className={cn(
                            "hidden whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:table-cell",
                            event.change < 0 ? "text-emerald-700" : "text-red-600",
                          )}
                        >
                          {goods ? "" : event.change < 0 ? `−${money(-event.change)}` : `+${money(event.change)}`}
                        </td>
                        <td className={cn("whitespace-nowrap px-3 py-2.5 text-right tabular-nums", index === 0 && "font-semibold")}>
                          {money(event.debtAfter)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              // A phone: the document, its sum and status; the date, the point and the invoice go under the
              // document's number until their columns come at 768 (the invoice hides again beside the side column).
              <table className="w-full text-sm">
                <thead>
                  <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2.5">Документ</th>
                    <th className="hidden px-3 py-2.5 md:table-cell">Дата</th>
                    <th className="hidden px-3 py-2.5 md:table-cell">Точка</th>
                    <th className="hidden px-3 py-2.5 md:table-cell xl:hidden min-[1440px]:table-cell">Накладная</th>
                    <th className="px-3 py-2.5 text-right">Сумма</th>
                    <th className="px-3 py-2.5">Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {data.documents.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                        Приёмок от этого поставщика пока нет.
                      </td>
                    </tr>
                  ) : null}
                  {data.documents.map((doc) => (
                    <tr key={doc.id} className="border-b last:border-b-0">
                      <td className="px-3 py-2.5">
                        <Link href={`/dashboard/stock/documents/${doc.id}`} className="font-semibold hover:text-primary">
                          {doc.label}
                        </Link>
                        {doc.kind === "supplier_return" ? <span className="ml-1.5 text-xs text-muted-foreground">возврат</span> : null}
                        <span className="block text-xs text-muted-foreground md:hidden">
                          {dayMonth(doc.docDate, data.today)} · {doc.warehouseName}
                          {doc.supplierDoc ? ` · накладная ${doc.supplierDoc}` : ""}
                        </span>
                        {doc.supplierDoc ? (
                          <span className="hidden text-xs text-muted-foreground xl:block min-[1440px]:hidden">накладная {doc.supplierDoc}</span>
                        ) : null}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 tabular-nums md:table-cell">{dayMonth(doc.docDate, data.today)}</td>
                      <td className="hidden max-w-48 truncate px-3 py-2.5 md:table-cell">{doc.warehouseName}</td>
                      <td className="hidden max-w-40 truncate px-3 py-2.5 text-muted-foreground md:table-cell xl:hidden min-[1440px]:table-cell">
                        {doc.supplierDoc ?? "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{doc.amount === null ? "—" : money(doc.amount)}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={doc.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>

        <div className="grid content-start gap-3 sm:grid-cols-2 xl:grid-cols-1">
          <Card className="p-4">
            <h3 className="mb-2 text-sm font-semibold">К оплате</h3>
            {data.due.length === 0 ? (
              <p className="text-sm text-muted-foreground">{summary.debt > 0 ? "Без сроков." : "Ничего — всё оплачено."}</p>
            ) : (
              <div className="space-y-1.5 text-sm">
                {data.due.map((item) => {
                  const late = item.overdue && item.dueOn ? Math.round((Date.parse(data.today) - Date.parse(item.dueOn)) / 86400000) : 0;
                  return (
                    <div key={`${item.label}-${item.dueOn}`} className="flex items-start justify-between gap-3">
                      <span className={cn("min-w-0", item.overdue && "text-red-600")}>
                        {item.documentId ? (
                          <Link href={`/dashboard/stock/documents/${item.documentId}`} className="hover:underline">
                            {item.label}
                          </Link>
                        ) : (
                          item.label
                        )}
                        <span className="block text-xs text-muted-foreground">
                          {item.dueOn ? (item.overdue ? `просрочено ${late} ${days(late)}` : `до ${dayMonth(item.dueOn, data.today)}`) : "сразу"}
                        </span>
                      </span>
                      <b className="tabular-nums">{money(item.amount)}</b>
                    </div>
                  );
                })}
                <div className="flex justify-between border-t pt-2 font-semibold">
                  <span>Всего</span>
                  <b className="tabular-nums text-red-600">{money(summary.debt)}</b>
                </div>
              </div>
            )}
          </Card>
          <Card className="p-4 text-sm">
            <h3 className="mb-2 text-sm font-semibold">Контакты и условия</h3>
            <dl className="space-y-1.5">
              {(
                [
                  ["Телефон", supplier.phone],
                  ["Контакт", supplier.contact],
                  ["Отсрочка", supplier.paymentDays === null ? "платим сразу" : `${supplier.paymentDays} ${days(supplier.paymentDays)}`],
                  ["Начальный долг", supplier.openingDebt > 0 ? `${money(supplier.openingDebt)} ${unit}` : null],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right font-medium">{value ?? "—"}</dd>
                </div>
              ))}
            </dl>
            {supplier.details ? (
              <div className="mt-3 border-t pt-2">
                <span className="text-xs text-muted-foreground">Реквизиты</span>
                <p className="whitespace-pre-line">{supplier.details}</p>
              </div>
            ) : null}
            {supplier.comment ? (
              <div className="mt-3 border-t pt-2">
                <span className="text-xs text-muted-foreground">Комментарий</span>
                <p className="whitespace-pre-line">{supplier.comment}</p>
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      {dialog?.type === "edit" ? (
        <SupplierFormDialog supplier={supplier} today={data.today} onClose={() => setDialog(null)} onDone={(_, text) => done(text)} />
      ) : null}
      {dialog?.type === "pay" ? (
        <SupplierPayDialog supplierId={supplier.id} currency={data.currency} initialMode={dialog.mode} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </div>
  );
}
