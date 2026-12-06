"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Loader2, Pencil, SlidersHorizontal } from "lucide-react";

import { StatusBadge } from "@/components/stock/documents-list";
import { MinStockCell, stockTone } from "@/components/stock/min-stock-cell";
import { DocumentKindLabel } from "@/components/stock/new-document";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel, formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { parseQuantity } from "@/modules/catalog/variant-helpers";
import { adjustVariantStock, loadProductStock, type ProductStockData, type ProductStockVariant } from "@/modules/stock/stock.actions";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const fq = (value: number) => quantityFormat.format(value);

/** Stock of one product: loads it and reloads after «Поправить». */
export function useProductStock(productId: string | null | undefined, enabled: boolean) {
  const [data, setData] = useState<ProductStockData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    if (!productId || !enabled) return null;
    setLoading(true);
    const result = await loadProductStock(productId);
    setLoading(false);
    if (!result.ok) {
      setError(result.error);
      return null;
    }
    setError(null);
    setData(result.data);
    return result.data;
  }, [productId, enabled]);

  return { data, error, loading, reload };
}

/** The «Склад» tab of the product card: stock by point, «Поправить», the last documents. */
export function ProductStockTab({
  productId,
  onChanged,
}: {
  productId: string;
  /** After a fix: new totals per variant for the rest of the card. */
  onChanged: (variants: ProductStockVariant[], notice: string) => void;
}) {
  const stock = useProductStock(productId, true);
  const [adjust, setAdjust] = useState<{ variantId: string; warehouseId: string } | null>(null);
  const { reload } = stock;

  useEffect(() => {
    void reload();
  }, [reload]);

  if (stock.error) return <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{stock.error}</p>;
  if (!stock.data) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Загрузка остатков…
      </div>
    );
  }
  const data = stock.data;
  const points = data.warehouses;
  const withVariants = data.variants.length > 1 || data.variants.some((variant) => variant.title);
  const total = data.variants.reduce((sum, variant) => sum + variant.total, 0);
  const firstPoint = points.find((point) => point.isMain && !point.archivedAt) ?? points.find((point) => !point.archivedAt);
  const hasMinimums = data.variants.some((variant) => variant.min !== null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm">
          <p>
            Всего на точках: <b className="tabular-nums">{fq(Math.round(total * 1000) / 1000)} шт</b>
          </p>
          {data.canSeeCost ? (
            <p className="text-muted-foreground">
              Себестоимость (средняя):{" "}
              {data.avgCost === null ? "неизвестна — нет приёмок с ценой" : <b className="text-foreground">{`${formatAmount(data.avgCost)} ${currencyLabel(data.currency)}`}</b>}
            </p>
          ) : null}
        </div>
        {data.canAdjust && firstPoint ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setAdjust({ variantId: data.variants[0]?.variantId ?? "", warehouseId: firstPoint.id })}
          >
            <SlidersHorizontal />
            Поправить остаток
          </Button>
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-lg border">
        {/* A phone: tighter cells and a first column wide enough for a short name on one line,
            so «Всего» stays in view with two points; more points scroll inside the table. */}
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {withVariants ? <th className="min-w-28 px-2 py-2.5 sm:px-3">Вариант</th> : null}
              {points.map((point) => (
                <th key={point.id} className="px-2 py-2.5 text-right normal-case sm:px-3">
                  {point.name}
                  {point.archivedAt ? <span className="block text-[11px] font-normal">в архиве</span> : null}
                </th>
              ))}
              <th className="bg-slate-100/70 px-2 py-2.5 text-right sm:px-3">Всего</th>
              <th className="px-2 py-2.5 text-right sm:px-3">Резерв</th>
              <th className="px-2 py-2.5 text-right sm:px-3" title="Минимальный остаток: на нём и ниже — «мало», пора заказать">
                Мин.
              </th>
            </tr>
          </thead>
          <tbody>
            {data.variants.map((variant) => (
              <tr key={variant.variantId} className={cn("border-b last:border-b-0", !variant.isActive && "text-muted-foreground")}>
                {withVariants ? (
                  <td className="px-2 py-2 sm:px-3">
                    {variant.title || "—"}
                    <span className="block whitespace-nowrap font-mono text-xs text-muted-foreground">{variant.sku}</span>
                  </td>
                ) : null}
                {points.map((point) => {
                  const quantity = variant.byWarehouse[point.id] ?? 0;
                  const editable = data.canAdjust && !point.archivedAt;
                  return (
                    <td key={point.id} className="px-2 py-1.5 text-right tabular-nums sm:px-3">
                      {editable ? (
                        <button
                          type="button"
                          onClick={() => setAdjust({ variantId: variant.variantId, warehouseId: point.id })}
                          className={cn(
                            "group inline-flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-primary/5 hover:text-primary",
                            quantity === 0 && "text-slate-400",
                          )}
                          title="Поправить остаток на этой точке"
                        >
                          <Pencil className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />
                          {fq(quantity)}
                        </button>
                      ) : (
                        <span className={cn("px-2", quantity === 0 && "text-slate-400")}>{fq(quantity)}</span>
                      )}
                    </td>
                  );
                })}
                <td
                  className={cn(
                    "bg-slate-50/70 px-2 py-2 text-right font-semibold tabular-nums sm:px-3",
                    stockTone(variant.total, variant.min, hasMinimums),
                  )}
                >
                  {fq(variant.total)}
                </td>
                <td className="px-2 py-2 text-right tabular-nums text-muted-foreground sm:px-3">
                  {variant.reserved ? fq(variant.reserved) : "—"}
                </td>
                <td className="px-2 py-1.5 text-right sm:px-3">
                  <MinStockCell
                    variantId={variant.variantId}
                    value={variant.min}
                    canEdit={data.canSetMin}
                    label={variant.title || variant.sku}
                    onSaved={() => void reload()}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Остаток меняется только документами склада.{" "}
        {data.canAdjust
          ? "«Поправить» сам создаёт и проводит инвентаризацию по одной позиции — кто и когда поправил, видно в документах."
          : "Поправить остаток может владелец или администратор."}
      </p>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Последние документы</h3>
          <Link href={`/dashboard/stock/documents?product=${productId}`} className="text-xs text-primary hover:underline">
            Все документы по товару
          </Link>
        </div>
        {data.recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">Документов с этим товаром ещё нет.</p>
        ) : (
          <div className="divide-y rounded-lg border">
            {data.recent.map((doc) => {
              const [year, month, day] = doc.docDate.split("-");
              return (
                <Link
                  key={doc.id}
                  href={`/dashboard/stock/documents/${doc.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm hover:bg-slate-50"
                >
                  <span className="w-20 font-semibold">{doc.label}</span>
                  <DocumentKindLabel kind={doc.kind} className="w-44 text-sm" />
                  <span className="w-24 tabular-nums text-muted-foreground">
                    {day}.{month}.{year}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{doc.warehouseName}</span>
                  <span
                    className={cn(
                      "w-16 text-right font-medium tabular-nums",
                      doc.quantity > 0 ? "text-emerald-600" : doc.quantity < 0 ? "text-red-600" : "text-muted-foreground",
                    )}
                  >
                    {doc.status === "draft" ? "—" : doc.quantity > 0 ? `+${fq(doc.quantity)}` : doc.quantity < 0 ? `−${fq(-doc.quantity)}` : "0"}
                  </span>
                  <StatusBadge status={doc.status} />
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {adjust ? (
        <AdjustStockDialog
          data={data}
          initial={adjust}
          onClose={() => setAdjust(null)}
          onDone={async (notice) => {
            setAdjust(null);
            const fresh = await reload();
            if (fresh) onChanged(fresh.variants, notice);
          }}
        />
      ) : null}
    </div>
  );
}

/** «Поправить остаток»: what is really at the point now. Posts a one-line count at once. */
export function AdjustStockDialog({
  data,
  initial,
  onClose,
  onDone,
}: {
  data: ProductStockData;
  initial: { variantId: string; warehouseId: string };
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  const [variantId, setVariantId] = useState(initial.variantId || data.variants[0]?.variantId || "");
  const [warehouseId, setWarehouseId] = useState(initial.warehouseId);
  const variant = data.variants.find((item) => item.variantId === variantId);
  const current = variant?.byWarehouse[warehouseId] ?? 0;
  const [value, setValue] = useState(String(current));
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const points = data.warehouses.filter((point) => !point.archivedAt);
  const parsed = parseQuantity(value);
  const diff = parsed === null ? null : Math.round((parsed - current) * 1000) / 1000;

  function pick(nextVariant: string, nextPoint: string) {
    setVariantId(nextVariant);
    setWarehouseId(nextPoint);
    const next = data.variants.find((item) => item.variantId === nextVariant);
    setValue(String(next?.byWarehouse[nextPoint] ?? 0));
  }

  function submit() {
    setError(null);
    if (parsed === null) {
      setError("Остаток — число 0 или больше, до 3 знаков после запятой.");
      return;
    }
    startTransition(async () => {
      const result = await adjustVariantStock({ variantId, warehouseId, quantity: value, comment });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onDone(result.data.number ? `Остаток поправлен: ${result.data.number} проведён.` : "Остаток не изменился.");
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Поправить остаток</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Впишите, сколько на точке на самом деле. Разница проведётся инвентаризацией и останется в истории.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {data.variants.length > 1 || data.variants.some((item) => item.title) ? (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Вариант</span>
              <select className={selectClassName} value={variantId} onChange={(event) => pick(event.target.value, warehouseId)}>
                {data.variants.map((item) => (
                  <option key={item.variantId} value={item.variantId}>
                    {item.title || item.sku}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Точка</span>
            <select className={selectClassName} value={warehouseId} onChange={(event) => pick(variantId, event.target.value)}>
              {points.map((point) => (
                <option key={point.id} value={point.id}>
                  {point.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <span className="block text-sm font-medium">Сейчас по учёту</span>
              <div className="flex h-10 items-center text-sm font-semibold tabular-nums">{fq(current)} шт</div>
            </div>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">На самом деле</span>
              <Input
                inputMode="decimal"
                value={value}
                autoFocus
                onFocus={(event) => event.target.select()}
                onChange={(event) => setValue(event.target.value)}
                aria-invalid={parsed === null || undefined}
              />
            </label>
          </div>
          {diff !== null && diff !== 0 ? (
            <p className={cn("text-sm font-medium", diff < 0 ? "text-red-600" : "text-emerald-600")}>
              {diff < 0 ? `Спишется ${fq(-diff)} шт` : `Оприходуется ${fq(diff)} шт`}
            </p>
          ) : null}
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Комментарий</span>
            <Input
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Пересчитали, нашли, пересорт…"
              maxLength={500}
            />
          </label>
          {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy || parsed === null || diff === 0}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Провести
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
