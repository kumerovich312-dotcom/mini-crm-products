"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDownToLine, Check, ChevronDown, ClipboardCheck, MoreHorizontal, Package, Plus, ScanLine, Settings2, Store } from "lucide-react";

import { CategoryPicker } from "@/components/catalog/category-picker";
import { MinStockCell, stockTone } from "@/components/stock/min-stock-cell";
import { NewDocumentMenu, useNewDocument } from "@/components/stock/new-document";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel, formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { StockPageData } from "@/modules/stock/stock.actions";
import { WAREHOUSE_KIND_LABELS, type StockAvailability, type Warehouse, type WarehouseKind } from "@/modules/stock/types";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const q = (value: number) => quantityFormat.format(value);
const HIDDEN_KEY = "stock-hidden-points";

const KIND_TONE: Record<WarehouseKind, string> = {
  shop: "bg-blue-50 text-blue-700",
  warehouse: "bg-slate-100 text-slate-600",
  pickup: "bg-amber-50 text-amber-700",
};

function Tile({
  label,
  value,
  note,
  tone,
  active,
  onClick,
  className,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: string;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        "min-w-0 rounded-xl border bg-card px-3 py-3 text-left shadow-soft transition-colors sm:px-4",
        onClick && "hover:border-primary/40",
        active && "border-primary/50 ring-2 ring-primary/10",
        className,
      )}
    >
      <p className="text-xs text-muted-foreground">{label}</p>
      {/* The number never breaks; on a narrow tile the note goes under it as a whole. */}
      <p className={cn("mt-1 flex flex-wrap items-baseline gap-x-2 text-xl font-semibold tabular-nums", tone)}>
        <span className="whitespace-nowrap">{value}</span>
        {note ? <span className="whitespace-nowrap text-xs font-normal text-muted-foreground">{note}</span> : null}
      </p>
    </button>
  );
}

/** Which point columns to show; remembered in this browser. */
function PointsChooser({
  warehouses,
  hidden,
  onChange,
  canManage,
  className,
}: {
  warehouses: Warehouse[];
  hidden: Set<string>;
  onChange: (hidden: Set<string>) => void;
  canManage: boolean;
  className?: string;
}) {
  const shown = warehouses.filter((point) => !hidden.has(point.id)).length;
  const setOnly = (kinds: WarehouseKind[] | null) =>
    onChange(new Set(kinds ? warehouses.filter((point) => !kinds.includes(point.kind)).map((point) => point.id) : []));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn("justify-between sm:min-w-52", className)}>
          <span className="inline-flex min-w-0 items-center gap-2">
            <Store className="size-4" />
            <span className="truncate">
              {warehouses.length <= 1 ? (warehouses[0]?.name ?? "Точки") : `Точки: ${shown} из ${warehouses.length}`}
            </span>
          </span>
          <ChevronDown className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-2">
        <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Показывать колонки</p>
        <div className="flex flex-wrap gap-1.5 px-2 pb-2 pt-1">
          <button type="button" className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs text-blue-700" onClick={() => setOnly(null)}>
            Все
          </button>
          <button type="button" className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs" onClick={() => setOnly(["shop", "pickup"])}>
            Магазины
          </button>
          <button type="button" className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs" onClick={() => setOnly(["warehouse"])}>
            Склады
          </button>
        </div>
        {warehouses.map((point) => {
          const on = !hidden.has(point.id);
          return (
            <button
              key={point.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => {
                const next = new Set(hidden);
                if (on) next.add(point.id);
                else next.delete(point.id);
                if (next.size < warehouses.length) onChange(next);
              }}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <span
                className={cn(
                  "inline-flex size-[17px] items-center justify-center rounded-[5px] border-2",
                  on ? "border-primary bg-primary text-white" : "border-slate-300",
                )}
              >
                {on ? <Check className="size-3" strokeWidth={3.5} /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{point.name}</span>
              <span className="text-xs text-muted-foreground">{WAREHOUSE_KIND_LABELS[point.kind].toLowerCase()}</span>
            </button>
          );
        })}
        <div className="my-1.5 border-t" />
        {canManage ? (
          <Link href="/dashboard/warehouses?new=1" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-primary hover:bg-accent">
            <Plus className="size-4" />
            Добавить точку
          </Link>
        ) : null}
        <Link href="/dashboard/warehouses" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
          <Settings2 className="size-4" />
          Склады и точки…
        </Link>
      </PopoverContent>
    </Popover>
  );
}

export function StockGrid({ data }: { data: StockPageData }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(params.get("q") ?? "");
  const newDocument = useNewDocument(data.warehouses, data.categories, data.ownPoint);
  // A changed «Мин.» shows at once; the page data comes again with router.refresh().
  const [minimums, setMinimums] = useState<Record<string, number | null>>({});
  const [source, setSource] = useState(data);
  if (source !== data) {
    setSource(data);
    setMinimums({});
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
      if (Array.isArray(saved)) setHidden(new Set(saved.filter((id) => typeof id === "string")));
    } catch {
      // A damaged value only means all columns are shown.
    }
  }, []);

  function changeHidden(next: Set<string>) {
    setHidden(next);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
  }

  function setParam(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    router.push(`${pathname}${next.size ? `?${next}` : ""}`);
  }

  const columns = useMemo(() => {
    const shown = data.warehouses.filter((point) => !hidden.has(point.id));
    return shown.length > 0 ? shown : data.warehouses;
  }, [data.warehouses, hidden]);
  const availability = (params.get("stock") as StockAvailability | null) ?? "all";
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  const multi = data.warehouses.length > 1;

  // Five tiles on a tablet: three in the first row, two in the second, no hole.
  const tileTop = data.canSeeCost ? "sm:col-span-2 lg:col-span-1" : undefined;
  const tileBottom = data.canSeeCost ? "sm:col-span-3 lg:col-span-1" : undefined;
  // Number columns: tighter below 1024 px, so two points and the totals fit a tablet held upright.
  const numberCell = "px-2 py-2.5 text-right tabular-nums lg:px-3";
  const numberHead = "px-2 py-2.5 text-right font-semibold uppercase tracking-wide lg:px-3";

  return (
    <div className="space-y-4">
      {/* Phone: the points and «⋯» share the first row, «Приёмка» and «Документ» the second at equal width. */}
      <div className="flex flex-wrap items-center gap-2">
        {multi ? (
          <PointsChooser
            warehouses={data.warehouses}
            hidden={hidden}
            onChange={changeHidden}
            canManage={data.canManagePoints}
            className="order-1 min-w-0 grow basis-[calc(100%-3rem)] sm:order-none sm:grow-0 sm:basis-auto"
          />
        ) : null}
        <div className="hidden flex-1 sm:block" />
        {data.canDraft ? (
          <>
            <Button className="order-3 flex-1 sm:order-none sm:flex-none" onClick={() => newDocument.create("receipt")} disabled={newDocument.busy}>
              <ArrowDownToLine />
              Приёмка
            </Button>
            <NewDocumentMenu
              onCreate={newDocument.create}
              busy={newDocument.busy}
              label="Документ"
              variant="outline"
              className="order-3 flex-1 sm:order-none sm:flex-none"
            />
            {/* Below 1024 px the row is full: the count starts from «Документ» or «⋯». */}
            <Button variant="outline" className="hidden lg:inline-flex" onClick={() => newDocument.create("count")} disabled={newDocument.busy}>
              <ClipboardCheck />
              Инвентаризация
            </Button>
          </>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="Ещё" className={cn(multi ? "order-2" : "order-4", "sm:order-none")}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {data.canDraft ? (
              <>
                <DropdownMenuItem className="lg:hidden" onSelect={() => newDocument.create("count")}>
                  Инвентаризация
                </DropdownMenuItem>
                <DropdownMenuSeparator className="lg:hidden" />
              </>
            ) : null}
            <DropdownMenuItem onSelect={() => router.push("/dashboard/stock/documents")}>Все документы</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push("/dashboard/warehouses")}>Склады и точки</DropdownMenuItem>
            {data.canManagePoints ? (
              <DropdownMenuItem onSelect={() => router.push("/dashboard/warehouses?new=1")}>Добавить точку</DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {newDocument.error ? (
        <div className="rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{newDocument.error}</div>
      ) : null}

      {/* Two tiles per row on a phone (the money tile takes a whole row), 3 + 2 on a tablet, one row from 1024 px. */}
      <div className={cn("grid grid-flow-row-dense grid-cols-2 gap-3", data.canSeeCost ? "sm:grid-cols-6 lg:grid-cols-5" : "lg:grid-cols-4")}>
        <Tile
          label="Позиций в наличии"
          value={q(data.totals.inStock)}
          active={availability === "in"}
          onClick={() => setParam({ stock: availability === "in" ? null : "in" })}
          className={tileTop}
        />
        {data.canSeeCost ? (
          <Tile
            className="col-span-2 lg:col-span-1"
            label="По себестоимости"
            note={data.totals.unknownCost > 0 ? `без цены ${q(data.totals.unknownCost)} шт` : undefined}
            value={`${formatAmount(data.totals.value ?? 0)} ${currencyLabel(data.currency)}`}
          />
        ) : null}
        <Tile label="В резерве" value={`${q(data.totals.reserved)} шт`} tone="text-violet-700" className={tileTop} />
        <Tile
          className={tileBottom}
          label="Мало — пора заказать"
          note="товаров"
          value={q(data.totals.low)}
          tone="text-amber-700"
          active={availability === "low"}
          onClick={() => setParam({ stock: availability === "low" ? null : "low" })}
        />
        <Tile
          label="Нет в наличии"
          value={q(data.totals.out)}
          tone="text-red-600"
          active={availability === "out"}
          onClick={() => setParam({ stock: availability === "out" ? null : "out" })}
          className={tileBottom}
        />
      </div>

      <Card className="overflow-hidden">
        {/* Phone: the search takes the first row, the two lists share the second (tighter, so «Все категории» and «Любое наличие» are not cut). */}
        <div className="grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-2 border-b p-3 sm:flex sm:flex-wrap">
          <CategoryPicker
            mode="filter"
            categories={data.categories}
            value={params.get("category") ?? ""}
            onChange={(value) => setParam({ category: value || null })}
            canManage={false}
            onCreated={() => undefined}
            className="max-sm:px-2.5 sm:w-56"
          />
          <form
            className="relative order-first col-span-2 sm:order-none sm:min-w-60 sm:flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              setParam({ q: search.trim() || null });
            }}
          >
            <ScanLine className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Название, артикул или штрих-код"
              title="Можно сканером: штрих-код и Enter"
              className="pl-9"
            />
          </form>
          <select
            className={cn(selectClassName, "max-sm:pr-2 sm:w-44")}
            value={availability}
            onChange={(event) => setParam({ stock: event.target.value === "all" ? null : event.target.value })}
            aria-label="Наличие"
          >
            <option value="all">Любое наличие</option>
            <option value="in">Есть в наличии</option>
            <option value="low">Мало (на минимуме)</option>
            <option value="out">Нет в наличии</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-slate-50 text-xs text-muted-foreground">
                <th className="sticky left-0 z-10 bg-slate-50 px-3 py-2.5 text-left font-semibold uppercase tracking-wide sm:min-w-52 lg:min-w-64">
                  Товар и вариант
                </th>
                {columns.map((point) => (
                  <th
                    key={point.id}
                    className="hidden min-w-24 px-2 py-2 text-right font-medium normal-case leading-tight text-slate-700 sm:table-cell lg:min-w-28 lg:px-3"
                  >
                    {multi ? (
                      <span className={cn("mb-0.5 inline-block rounded px-1.5 text-[10.5px] font-semibold", KIND_TONE[point.kind])}>
                        {WAREHOUSE_KIND_LABELS[point.kind]}
                      </span>
                    ) : null}
                    <span className="block">{point.name}</span>
                  </th>
                ))}
                {multi ? <th className={cn(numberHead, "hidden bg-slate-100/70 sm:table-cell")}>Всего</th> : null}
                <th className={cn(numberHead, "hidden sm:table-cell")}>Резерв</th>
                <th className={cn(numberHead, "px-3 sm:px-2")}>Доступно</th>
                <th
                  className={cn(numberHead, "hidden sm:table-cell")}
                  title="Минимальный остаток: на нём и ниже товар попадает в «Мало». Не задан — «мало» при 1–3 шт."
                >
                  Мин.
                </th>
              </tr>
            </thead>
            <tbody>
              {data.products.length === 0 ? (
                <tr>
                  <td colSpan={columns.length + 5} className="px-4 py-12 text-center text-muted-foreground">
                    <Package className="mx-auto mb-2 size-8 text-slate-300" />
                    Ничего не найдено. Измените поиск или фильтры.
                  </td>
                </tr>
              ) : null}
              {data.products.map((product) => {
                const header = (under: React.ReactNode) => (
                  <span className="inline-flex items-center gap-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-slate-400">
                      {product.photo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.photo} alt="" className="size-full object-cover" />
                      ) : (
                        <Package className="size-4" />
                      )}
                    </span>
                    <span className="min-w-0">
                      <Link href={`/dashboard/products/${product.productId}/edit?tab=stock`} className="font-semibold hover:text-primary">
                        {product.name}
                      </Link>
                      <span className="block font-mono text-[11.5px] text-muted-foreground">{product.sku}</span>
                      {under}
                    </span>
                  </span>
                );
                const hasMinimums = product.variants.some((variant) =>
                  variant.variantId in minimums ? minimums[variant.variantId] !== null : variant.min !== null,
                );
                type Variant = (typeof product.variants)[number];
                const minOf = (variant: Variant) => (variant.variantId in minimums ? minimums[variant.variantId] : variant.min);
                // A phone shows only «Доступно»: the points, the reserve and the minimum go under the name.
                const under = (variant: Variant) => {
                  const min = minOf(variant);
                  const parts: React.ReactNode[] = [];
                  if (multi) {
                    for (const point of columns) {
                      const quantity = variant.byWarehouse[point.id] ?? 0;
                      if (quantity) parts.push(`${point.name} ${q(quantity)}`);
                    }
                  } else if (variant.reserved > 0) parts.push(`всего ${q(variant.total)}`);
                  if (variant.reserved > 0) parts.push(<span className="text-violet-700">резерв {q(variant.reserved)}</span>);
                  if (data.canSetMin) {
                    // The «Мин.» column is hidden on a phone; its editor moves here, so a minimum can still be set.
                    parts.push(
                      <span className="inline-flex items-center align-middle">
                        мин.
                        <MinStockCell
                          variantId={variant.variantId}
                          value={min}
                          canEdit
                          label={variant.title ? `${product.name} · ${variant.title}` : product.name}
                          onSaved={(value) => {
                            setMinimums((current) => ({ ...current, [variant.variantId]: value }));
                            router.refresh();
                          }}
                        />
                      </span>,
                    );
                  } else if (min !== null) parts.push(`мин. ${q(min)}`);
                  if (parts.length === 0) return null;
                  return (
                    <span className="mt-0.5 block font-sans text-xs font-normal text-muted-foreground sm:hidden">
                      {parts.map((part, index) => (
                        <Fragment key={index}>
                          {index > 0 ? " · " : null}
                          {part}
                        </Fragment>
                      ))}
                    </span>
                  );
                };
                const valueCells = (variant: Variant) => {
                  const available = Math.max(0, variant.total - variant.reserved);
                  const min = minOf(variant);
                  const tone = stockTone(available, min, hasMinimums);
                  return (
                    <>
                      {columns.map((point) => (
                        <td
                          key={point.id}
                          className={cn(numberCell, "hidden sm:table-cell", !variant.byWarehouse[point.id] && "text-slate-300")}
                        >
                          {q(variant.byWarehouse[point.id] ?? 0)}
                        </td>
                      ))}
                      {multi ? (
                        <td
                          className={cn(
                            numberCell,
                            "hidden bg-slate-50/70 font-semibold sm:table-cell",
                            stockTone(variant.total, min, hasMinimums),
                          )}
                        >
                          {q(variant.total)}
                        </td>
                      ) : null}
                      <td className={cn(numberCell, "hidden sm:table-cell")}>
                        {variant.reserved > 0 ? <span className="text-violet-700">{q(variant.reserved)}</span> : <span className="text-slate-300">—</span>}
                      </td>
                      <td className={cn(numberCell, "whitespace-nowrap px-3 sm:px-2", available === 0 && "text-slate-300")}>
                        {multi ? (
                          <>
                            {/* Phone: «Всего» is hidden, so this number carries the «мало / нет» colour. */}
                            <span className={cn("font-semibold sm:hidden", tone)}>{q(available)}</span>
                            <span className="hidden sm:inline">{q(available)}</span>
                          </>
                        ) : (
                          <span className={tone}>{q(available)}</span>
                        )}
                      </td>
                      <td className="hidden px-2 py-1.5 text-right sm:table-cell lg:px-3">
                        <MinStockCell
                          variantId={variant.variantId}
                          value={min}
                          canEdit={data.canSetMin}
                          label={variant.title ? `${product.name} · ${variant.title}` : product.name}
                          onSaved={(value) => {
                            setMinimums((current) => ({ ...current, [variant.variantId]: value }));
                            router.refresh();
                          }}
                        />
                      </td>
                    </>
                  );
                };
                if (!product.hasOptions && product.variants.length === 1) {
                  return (
                    <tr key={product.productId} className="border-b">
                      <td className="sticky left-0 z-10 bg-white px-3 py-2">{header(under(product.variants[0]))}</td>
                      {valueCells(product.variants[0])}
                    </tr>
                  );
                }
                return [
                  <tr key={product.productId} className="border-b bg-slate-50/50">
                    <td className="sticky left-0 z-10 bg-slate-50 px-3 py-2">{header(null)}</td>
                    <td colSpan={columns.length + (multi ? 4 : 3)} />
                  </tr>,
                  ...product.variants.map((variant) => (
                    <tr key={variant.variantId} className={cn("border-b", !variant.isActive && "text-muted-foreground")}>
                      <td className="sticky left-0 z-10 bg-white py-2 pl-14 pr-3">
                        {variant.title || "Без варианта"}
                        {!variant.isActive ? <span className="ml-1.5 text-xs">(выключен)</span> : null}
                        <span className="block font-mono text-[11.5px] text-muted-foreground">{variant.sku}</span>
                        {under(variant)}
                      </td>
                      {valueCells(variant)}
                    </tr>
                  )),
                ];
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-sm text-muted-foreground">
          <span>
            {data.total === 0 ? "Нет товаров" : `Показано ${from}–${to} из ${q(data.total)} товаров`}
            {multi ? " · колонки точек идут в порядке из «Склады и точки»" : ""}
          </span>
          <div className="flex-1" />
          {pages > 1 ? (
            <div className="flex items-center gap-2">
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
        </div>
      </Card>
      {newDocument.dialog}
    </div>
  );
}
