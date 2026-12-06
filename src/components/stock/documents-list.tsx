"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FileText, Package, Search, X } from "lucide-react";

import { DocumentKindLabel, NewDocumentMenu, useNewDocument } from "@/components/stock/new-document";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { DocumentsPageData } from "@/modules/stock/documents.actions";
import {
  DOCUMENT_KINDS,
  DOCUMENT_KIND_ORDER,
  DOCUMENT_SOURCE_LABELS,
  DOCUMENT_STATUS_LABELS,
  documentNumber,
  type DocumentStatus,
  type StockDocumentListItem,
} from "@/modules/stock/types";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
/** "+2", "−6": a count shows the difference with its sign. */
const signed = (value: number, format: (value: number) => string) =>
  value > 0 ? `+${format(value)}` : value < 0 ? `−${format(-value)}` : format(0);
const TIME_ZONE = "Asia/Bishkek";

export const STATUS_STYLES: Record<DocumentStatus, string> = {
  draft: "bg-amber-50 text-amber-700",
  posted: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-slate-100 text-slate-500 line-through",
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  return (
    <span className={cn("inline-block rounded-md px-2 py-0.5 text-xs font-semibold", STATUS_STYLES[status])}>
      {DOCUMENT_STATUS_LABELS[status]}
    </span>
  );
}

function monthOptions() {
  const now = new Date();
  return Array.from({ length: 13 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - index, 1);
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const label = date.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });
    return { value, label: label.charAt(0).toUpperCase() + label.slice(1).replace(" г.", "") };
  });
}

function whatFor(item: StockDocumentListItem) {
  const source = DOCUMENT_SOURCE_LABELS[item.source];
  if (item.kind === "receipt" || item.kind === "supplier_return") {
    return { main: item.supplier ?? "Поставщик не указан", sub: item.supplierDoc ? `накладная ${item.supplierDoc}` : source };
  }
  if (item.kind === "writeoff" || item.kind === "customer_return") return { main: item.reason ?? "—", sub: item.comment ?? source };
  return { main: item.comment ?? (source || "—"), sub: item.comment ? source : "" };
}

export function DocumentsList({ data }: { data: DocumentsPageData }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [search, setSearch] = useState(params.get("q") ?? "");
  const newDocument = useNewDocument(data.warehouses, data.categories, data.ownPoint);
  const kind = params.get("kind") ?? "";
  const months = monthOptions();
  // Phone: the tabs are one strip that scrolls sideways — the chosen tab stays in view.
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabStrip.current;
    const chosen = strip?.querySelector<HTMLElement>("[aria-pressed='true']");
    if (strip && chosen) strip.scrollLeft = Math.max(0, chosen.offsetLeft - 12);
  }, [kind]);

  function setParam(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    router.push(`${pathname}${next.size ? `?${next}` : ""}`);
  }

  const all = Object.values(data.counts).reduce((sum, count) => sum + count, 0);
  const tabs: Array<{ id: string; label: string; count: number }> = [
    { id: "", label: "Все", count: all },
    ...DOCUMENT_KIND_ORDER.filter((item) => item !== "customer_return" && item !== "supplier_return").map((item) => ({
      id: item,
      label: DOCUMENT_KINDS[item].label,
      count: data.counts[item] ?? 0,
    })),
    { id: "returns", label: "Возвраты", count: (data.counts.customer_return ?? 0) + (data.counts.supplier_return ?? 0) },
  ];
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  return (
    <div className="space-y-3">
      {newDocument.error ? (
        <div className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{newDocument.error}</div>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex items-start gap-2 border-b px-3 pt-3">
          <div
            ref={tabStrip}
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id || "all"}
                type="button"
                aria-pressed={kind === tab.id}
                onClick={() => setParam({ kind: tab.id || null })}
                className={cn(
                  "mb-3 shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors max-sm:py-2",
                  kind === tab.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-accent",
                )}
              >
                {tab.label}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">{tab.count}</span>
              </button>
            ))}
          </div>
          {data.canDraft ? (
            <div className="mb-3 hidden shrink-0 sm:block">
              <NewDocumentMenu onCreate={newDocument.create} busy={newDocument.busy} />
            </div>
          ) : null}
        </div>
        {/* Phone: the search first, then two controls per row; the new-document button pairs with the last list. */}
        <div className="grid grid-cols-2 gap-2 border-b p-3 sm:flex sm:flex-wrap">
          {data.ownPoint?.only ? (
            <span
              className="col-span-2 inline-flex min-h-10 items-center gap-2 rounded-md border border-violet-200 bg-violet-50 px-3 text-sm text-violet-800"
              title="Видны документы своей точки и перемещения на неё"
            >
              Только своя точка: <b className="font-semibold">{data.ownPoint.warehouseName}</b>
            </span>
          ) : null}
          {data.product ? (
            <span className="col-span-2 inline-flex h-10 min-w-0 items-center gap-2 rounded-md border border-primary/30 bg-primary/5 pl-3 pr-1 text-sm">
              <Package className="size-4 shrink-0 text-primary" />
              <Link
                href={`/dashboard/products/${data.product.id}/edit?tab=stock`}
                className="min-w-0 flex-1 truncate font-medium hover:text-primary sm:max-w-64 sm:flex-none"
              >
                {data.product.name}
              </Link>
              <button
                type="button"
                onClick={() => setParam({ product: null })}
                className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground max-sm:p-2"
                aria-label="Показать документы по всем товарам"
                title="Показать документы по всем товарам"
              >
                <X className="size-4" />
              </button>
            </span>
          ) : null}
          <select
            className={cn(selectClassName, "max-sm:pr-2 sm:w-auto sm:flex-1 lg:w-48 lg:flex-none")}
            value={params.get("month") ?? ""}
            onChange={(event) => setParam({ month: event.target.value || null })}
            aria-label="Месяц"
          >
            <option value="">За всё время</option>
            {months.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </select>
          <select
            className={cn(selectClassName, "max-sm:pr-2 sm:w-auto sm:flex-1 lg:w-52 lg:flex-none")}
            value={params.get("point") ?? ""}
            onChange={(event) => setParam({ point: event.target.value || null })}
            aria-label="Точка"
          >
            <option value="">Все точки</option>
            {data.warehouses.map((point) => (
              <option key={point.id} value={point.id}>
                {point.name}
                {point.archivedAt ? " (в архиве)" : ""}
              </option>
            ))}
          </select>
          <select
            className={cn(selectClassName, "max-sm:pr-2 sm:w-auto sm:flex-1 lg:w-44 lg:flex-none", !data.canDraft && "max-sm:col-span-2")}
            value={params.get("status") ?? ""}
            onChange={(event) => setParam({ status: event.target.value || null })}
            aria-label="Статус"
          >
            <option value="">Любой статус</option>
            <option value="draft">Черновики</option>
            <option value="posted">Проведённые</option>
            <option value="cancelled">Отменённые</option>
          </select>
          {data.canDraft ? (
            <NewDocumentMenu onCreate={newDocument.create} busy={newDocument.busy} label="Документ" className="sm:hidden" />
          ) : null}
          <form
            className="relative order-first col-span-2 sm:order-none sm:min-w-60 sm:flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              setParam({ q: search.trim() || null });
            }}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Номер, поставщик, причина, товар"
              className="pl-9"
            />
          </form>
        </div>

        <div className="overflow-x-auto">
          {/*
            Columns by width, so the table needs no sideways scroll: a phone shows the number (with the kind, the date
            and the supplier or reason under it) and the sum with the status; the rest comes back as the window grows.
          */}
          <table className="w-full text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Номер</th>
                <th className="hidden px-3 py-2.5 sm:table-cell">Дата</th>
                <th className="hidden px-3 py-2.5 sm:table-cell">Вид</th>
                <th className="hidden px-3 py-2.5 lg:table-cell">Точка</th>
                <th className="hidden whitespace-normal px-3 py-2.5 md:table-cell">Поставщик или причина</th>
                <th className={cn("px-3 py-2.5 text-right", data.canSeeCost && "hidden min-[1440px]:table-cell")}>Кол-во</th>
                {data.canSeeCost ? <th className="px-3 py-2.5 text-right">Сумма</th> : null}
                <th className="hidden px-3 py-2.5 sm:table-cell">Статус</th>
                <th className="hidden px-3 py-2.5 min-[1440px]:table-cell">Автор</th>
              </tr>
            </thead>
            <tbody>
              {data.items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-muted-foreground">
                    <FileText className="mx-auto mb-2 size-8 text-slate-300" />
                    Документов нет. Приёмка, списание, перемещение — кнопкой «Новый документ».
                  </td>
                </tr>
              ) : null}
              {data.items.map((item) => {
                const text = whatFor(item);
                const href = `/dashboard/stock/documents/${item.id}`;
                const time = new Date(item.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });
                const [year, month, day] = item.docDate.split("-");
                const date = `${day}.${month}${year !== String(new Date().getFullYear()) ? `.${year}` : ""}, ${time}`;
                const route = item.toWarehouseName ? `${item.warehouseName} → ${item.toWarehouseName}` : null;
                // Under the number while «Поставщик или причина» is hidden: a transfer shows its way.
                const note = route ?? (text.main !== "—" ? text.main : null);
                // Phone: the status sits under the key number, its own column is hidden.
                const phoneStatus = (
                  <span className="mt-1 block sm:hidden">
                    <StatusBadge status={item.status} />
                  </span>
                );
                return (
                  <tr
                    key={item.id}
                    className="cursor-pointer border-b last:border-b-0 hover:bg-slate-50"
                    onClick={() => router.push(href)}
                  >
                    <td className="px-3 py-2.5 max-sm:align-top">
                      <Link href={href} onClick={(event) => event.stopPropagation()} className="whitespace-nowrap font-semibold hover:text-primary">
                        {documentNumber(item.kind, item.number)}
                      </Link>
                      <span className="mt-0.5 block text-xs text-muted-foreground sm:hidden">
                        {DOCUMENT_KINDS[item.kind].label} · <span className="whitespace-nowrap tabular-nums">{date}</span>
                      </span>
                      {note ? (
                        <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere] md:hidden">{note}</span>
                      ) : null}
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 tabular-nums sm:table-cell">{date}</td>
                    <td className="hidden px-3 py-2.5 sm:table-cell">
                      <DocumentKindLabel kind={item.kind} />
                    </td>
                    <td className="hidden max-w-44 px-3 py-2.5 lg:table-cell 2xl:max-w-56">
                      <span className="block truncate">{item.warehouseName}</span>
                      {item.toWarehouseName ? (
                        <span className="block truncate text-xs text-muted-foreground">→ {item.toWarehouseName}</span>
                      ) : null}
                    </td>
                    {/*
                      Two lines at most, in what is left of the row. A one-line cell would hold its full width
                      and push the table sideways as soon as dates get a year or a name gets longer.
                    */}
                    <td className="hidden px-3 py-2.5 md:table-cell 2xl:max-w-96">
                      <span className="line-clamp-2 [overflow-wrap:anywhere]">{text.main}</span>
                      {text.sub ? (
                        <span className="line-clamp-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{text.sub}</span>
                      ) : null}
                      {route ? <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere] lg:hidden">{route}</span> : null}
                    </td>
                    <td
                      className={cn(
                        "whitespace-nowrap px-3 py-2.5 text-right tabular-nums max-sm:align-top",
                        data.canSeeCost && "hidden min-[1440px]:table-cell",
                      )}
                    >
                      {item.kind === "count" ? signed(item.quantity, (value) => quantityFormat.format(value)) : quantityFormat.format(item.quantity)}
                      {data.canSeeCost ? null : phoneStatus}
                    </td>
                    {data.canSeeCost ? (
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums max-sm:align-top">
                        {item.amount === null ? (
                          <span className="text-slate-300">—</span>
                        ) : item.kind === "count" ? (
                          signed(Math.round(item.amount), formatAmount)
                        ) : (
                          formatAmount(Math.round(item.amount))
                        )}
                        {phoneStatus}
                      </td>
                    ) : null}
                    <td className="hidden px-3 py-2.5 sm:table-cell">
                      <StatusBadge status={item.status} />
                    </td>
                    <td className="hidden max-w-28 truncate whitespace-nowrap px-3 py-2.5 text-muted-foreground min-[1440px]:table-cell 2xl:max-w-40">
                      {item.authorName}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pages > 1 ? (
          <div className="flex items-center justify-end gap-2 border-t px-4 py-3 text-sm text-muted-foreground">
            <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setParam({ page: String(data.page - 1) })}>
              Назад
            </Button>
            <span>
              {data.page} из {pages}
            </span>
            <Button variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setParam({ page: String(data.page + 1) })}>
              Дальше
            </Button>
          </div>
        ) : null}
      </Card>
      {newDocument.dialog}
    </div>
  );
}
