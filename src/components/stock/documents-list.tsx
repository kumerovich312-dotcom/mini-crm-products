"use client";

import { useState } from "react";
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
        <div className="flex flex-wrap items-center gap-1 border-b px-3 pt-3">
          {tabs.map((tab) => (
            <button
              key={tab.id || "all"}
              type="button"
              onClick={() => setParam({ kind: tab.id || null })}
              className={cn(
                "mb-3 rounded-md px-3 py-1.5 text-sm transition-colors",
                kind === tab.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {tab.label}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{tab.count}</span>
            </button>
          ))}
          {data.canDraft ? (
            <div className="mb-3 ml-auto">
              <NewDocumentMenu onCreate={newDocument.create} busy={newDocument.busy} />
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 border-b p-3">
          {data.ownPoint?.only ? (
            <span
              className="inline-flex h-10 items-center gap-2 rounded-md border border-violet-200 bg-violet-50 px-3 text-sm text-violet-800"
              title="Видны документы своей точки и перемещения на неё"
            >
              Только своя точка: <b className="font-semibold">{data.ownPoint.warehouseName}</b>
            </span>
          ) : null}
          {data.product ? (
            <span className="inline-flex h-10 items-center gap-2 rounded-md border border-primary/30 bg-primary/5 pl-3 pr-1 text-sm">
              <Package className="size-4 text-primary" />
              <Link href={`/dashboard/products/${data.product.id}/edit?tab=stock`} className="max-w-64 truncate font-medium hover:text-primary">
                {data.product.name}
              </Link>
              <button
                type="button"
                onClick={() => setParam({ product: null })}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label="Показать документы по всем товарам"
                title="Показать документы по всем товарам"
              >
                <X className="size-4" />
              </button>
            </span>
          ) : null}
          <select
            className={cn(selectClassName, "w-48")}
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
            className={cn(selectClassName, "w-52")}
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
            className={cn(selectClassName, "w-44")}
            value={params.get("status") ?? ""}
            onChange={(event) => setParam({ status: event.target.value || null })}
            aria-label="Статус"
          >
            <option value="">Любой статус</option>
            <option value="draft">Черновики</option>
            <option value="posted">Проведённые</option>
            <option value="cancelled">Отменённые</option>
          </select>
          <form
            className="relative min-w-60 flex-1"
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
          <table className="w-full min-w-[960px] text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Номер</th>
                <th className="px-3 py-2.5">Дата</th>
                <th className="px-3 py-2.5">Вид</th>
                <th className="px-3 py-2.5">Точка</th>
                <th className="px-3 py-2.5">Поставщик или причина</th>
                <th className="px-3 py-2.5 text-right">Кол-во</th>
                {data.canSeeCost ? <th className="px-3 py-2.5 text-right">Сумма</th> : null}
                <th className="px-3 py-2.5">Статус</th>
                <th className="px-3 py-2.5">Автор</th>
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
                return (
                  <tr
                    key={item.id}
                    className="cursor-pointer border-b last:border-b-0 hover:bg-slate-50"
                    onClick={() => router.push(href)}
                  >
                    <td className="px-3 py-2.5 font-semibold">
                      <Link href={href} onClick={(event) => event.stopPropagation()} className="hover:text-primary">
                        {documentNumber(item.kind, item.number)}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                      {day}.{month}
                      {year !== String(new Date().getFullYear()) ? `.${year}` : ""}, {time}
                    </td>
                    <td className="px-3 py-2.5">
                      <DocumentKindLabel kind={item.kind} />
                    </td>
                    <td className="max-w-56 px-3 py-2.5">
                      <span className="block truncate">{item.warehouseName}</span>
                      {item.toWarehouseName ? (
                        <span className="block truncate text-xs text-muted-foreground">→ {item.toWarehouseName}</span>
                      ) : null}
                    </td>
                    <td className="max-w-72 px-3 py-2.5">
                      <span className="block truncate">{text.main}</span>
                      {text.sub ? <span className="block truncate text-xs text-muted-foreground">{text.sub}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      {item.kind === "count" ? signed(item.quantity, (value) => quantityFormat.format(value)) : quantityFormat.format(item.quantity)}
                    </td>
                    {data.canSeeCost ? (
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {item.amount === null ? (
                          <span className="text-slate-300">—</span>
                        ) : item.kind === "count" ? (
                          signed(Math.round(item.amount), formatAmount)
                        ) : (
                          formatAmount(Math.round(item.amount))
                        )}
                      </td>
                    ) : null}
                    <td className="px-3 py-2.5">
                      <StatusBadge status={item.status} />
                    </td>
                    <td className="max-w-40 truncate whitespace-nowrap px-3 py-2.5 text-muted-foreground">{item.authorName}</td>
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
