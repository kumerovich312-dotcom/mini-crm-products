"use client";

import { Fragment, useEffect, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AlertTriangle, GripVertical, Info, Loader2, MoreHorizontal, Plus, Store } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { currencyLabel, formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { WAREHOUSE_KIND_LABELS, type WarehouseKind, type WarehouseRow } from "@/modules/stock/types";
import {
  archiveWarehouse,
  deleteWarehouse,
  reorderWarehouses,
  restoreWarehouse,
  saveWarehouse,
  setMainWarehouse,
  type WarehouseInput,
} from "@/modules/stock/warehouses.actions";

const KIND_STYLES: Record<WarehouseKind, string> = {
  shop: "bg-blue-50 text-blue-700",
  warehouse: "bg-slate-100 text-slate-600",
  pickup: "bg-amber-50 text-amber-700",
};

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

export function KindBadge({ kind }: { kind: WarehouseKind }) {
  return (
    <span className={cn("inline-block rounded-[5px] px-2 py-0.5 text-[11.5px] font-semibold", KIND_STYLES[kind])}>
      {WAREHOUSE_KIND_LABELS[kind]}
    </span>
  );
}

const EMPTY_FORM: WarehouseInput = {
  id: null,
  name: "",
  kind: "shop",
  address: "",
  phone: "",
  sellsHere: true,
  botMentions: true,
};

function formFromRow(row: WarehouseRow): WarehouseInput {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    address: row.address ?? "",
    phone: row.phone ?? "",
    sellsHere: row.sellsHere,
    botMentions: row.botMentions,
  };
}

function PointDialog({
  form,
  onChange,
  onClose,
  onSave,
  busy,
  error,
}: {
  form: WarehouseInput;
  onChange: (form: WarehouseInput) => void;
  onClose: () => void;
  onSave: () => void;
  busy: boolean;
  error: string | null;
}) {
  const set = <K extends keyof WarehouseInput>(field: K, value: WarehouseInput[K]) => onChange({ ...form, [field]: value });
  const kinds: WarehouseKind[] = ["shop", "warehouse", "pickup"];
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <Store className="size-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-semibold">{form.id ? form.name || "Точка" : "Новая точка"}</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">Магазин, склад или пункт выдачи</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="point-name">
                Название
              </label>
              <Input
                id="point-name"
                autoFocus
                maxLength={100}
                value={form.name}
                placeholder="Например, Магазин на Токтогула"
                onChange={(event) => set("name", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Что это</p>
              <div className="inline-flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-1" role="radiogroup">
                {kinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={form.kind === kind}
                    onClick={() =>
                      onChange({
                        ...form,
                        kind,
                        // A new warehouse usually does not sell; a shop does.
                        ...(form.id ? {} : { sellsHere: kind !== "warehouse", botMentions: kind === "shop" }),
                      })
                    }
                    className={cn(
                      "rounded-md px-3 py-1.5 text-sm transition-colors",
                      form.kind === kind ? "bg-white font-semibold text-primary shadow-sm" : "text-slate-600 hover:text-slate-900",
                    )}
                  >
                    {WAREHOUSE_KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="point-address">
                  Адрес
                </label>
                <Input
                  id="point-address"
                  maxLength={300}
                  value={form.address}
                  placeholder="ТЦ, улица, дом"
                  onChange={(event) => set("address", event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="point-phone">
                  Телефон <span className="text-xs font-normal text-muted-foreground">для клиентов</span>
                </label>
                <Input
                  id="point-phone"
                  maxLength={40}
                  value={form.phone}
                  placeholder="+996 …"
                  onChange={(event) => set("phone", event.target.value)}
                />
              </div>
            </div>
            <div className="grid gap-2">
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:checked]:border-primary/40 has-[:checked]:bg-primary/5">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
                  checked={form.sellsHere}
                  onChange={(event) => set("sellsHere", event.target.checked)}
                />
                <span className="text-sm">
                  Здесь продают
                  <span className="block text-xs text-muted-foreground">
                    продажи на месте и заказы с выдачей здесь списываются с этой точки
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:checked]:border-primary/40 has-[:checked]:bg-primary/5">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
                  checked={form.botMentions}
                  onChange={(event) => set("botMentions", event.target.checked)}
                />
                <span className="text-sm">
                  Бот говорит о наличии здесь
                  <span className="block text-xs text-muted-foreground">
                    «есть в наличии: {form.name.trim() || "…"}», адрес и телефон — из этой карточки
                  </span>
                </span>
              </label>
            </div>
            {form.id ? null : (
              <div className="flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5 text-sm text-blue-950">
                <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
                <p>
                  Точка появится колонкой в «Остатках» с нулями. Товар туда — приёмкой, перемещением с другой точки или
                  оприходованием (начальные остатки).
                </p>
              </div>
            )}
            {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {form.id ? "Сохранить" : "Добавить точку"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WarehousesManager({
  rows,
  canManage,
  canSeeCost,
  currency,
  openNew,
}: {
  rows: WarehouseRow[];
  canManage: boolean;
  canSeeCost: boolean;
  currency: string;
  openNew?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [busy, startTransition] = useTransition();
  const [form, setFormState] = useState<WarehouseInput | null>(openNew && canManage ? EMPTY_FORM : null);
  // "?new=1" opens the dialog once (the «Добавить точку» button in the header, the «Точки» menu in «Остатки»).
  const setForm = (next: WarehouseInput | null) => {
    setFormState(next);
    if (!next && openNew) router.replace(pathname);
  };
  useEffect(() => {
    if (openNew && canManage) setFormState(EMPTY_FORM);
  }, [openNew, canManage]);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  const active = rows.filter((row) => !row.archivedAt);
  const archived = rows.filter((row) => row.archivedAt);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = order ? order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])) : active;
  const shown = [...ordered, ...archived];
  const canDrag = canManage && active.length > 1;

  function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) {
    setMessage(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        setOrder(null);
        return;
      }
      if (done) setMessage({ tone: "ok", text: done });
      router.refresh();
    });
  }

  function save() {
    if (!form) return;
    setFormError(null);
    startTransition(async () => {
      const result = await saveWarehouse(form);
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setMessage({ tone: "ok", text: form.id ? "Точка сохранена." : `Точка «${form.name.trim()}» добавлена.` });
      setForm(null);
      router.refresh();
    });
  }

  function toggle(row: WarehouseRow, field: "sellsHere" | "botMentions", value: boolean) {
    run(() => saveWarehouse({ ...formFromRow(row), [field]: value }));
  }

  function drop(targetId: string) {
    if (!dragging || dragging === targetId) return;
    const ids = ordered.map((row) => row.id);
    const from = ids.indexOf(dragging);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setOrder(ids);
    run(() => reorderWarehouses(ids), "Порядок точек сохранён — так же встанут колонки в «Остатках».");
  }

  return (
    <div className="space-y-3">
      {message ? (
        <div
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            message.tone === "ok" ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-red-100 bg-red-50 text-red-700",
          )}
        >
          {message.text}
        </div>
      ) : null}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          {/*
            Below 1024 px «Что это» goes under the name, below 1280 px the mark. Below 768 px the two switches get a row of
            their own under the point and the cost goes under the quantity — nothing scrolls sideways.
          */}
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="w-9 px-2 py-2.5" />
                {/* The name keeps a line of its own on a tablet: the other columns only need their headers. */}
                <th className="px-3 py-2.5 md:min-w-52">Точка</th>
                <th className="hidden px-3 py-2.5 lg:table-cell">Что это</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Продают здесь</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Бот называет</th>
                <th className="px-3 py-2.5 text-right">Штук</th>
                {canSeeCost ? (
                  <th className="hidden px-3 py-2.5 text-right md:table-cell">
                    <span className="xl:hidden">Себестоимость</span>
                    <span className="hidden xl:inline">По себестоимости</span>, {currencyLabel(currency)}
                  </th>
                ) : null}
                <th className="hidden px-3 py-2.5 xl:table-cell" />
                <th className="w-10 px-2 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {shown.map((row, index) => {
                const isArchived = !!row.archivedAt;
                const last = index === shown.length - 1;
                const locked = !canManage || busy || isArchived;
                const mark = row.isMain ? (
                  <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">Основная</span>
                ) : isArchived ? (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">В архиве</span>
                ) : !row.hasDocuments ? (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Новая</span>
                ) : null;
                const value = row.value === null ? (row.quantity > 0 ? "—" : "0") : formatAmount(Math.round(row.value));
                return (
                  <Fragment key={row.id}>
                    <tr
                      className={cn(
                        !last && "md:border-b",
                        isArchived && "bg-slate-50/60 text-muted-foreground",
                        dragging === row.id && "opacity-50",
                      )}
                      draggable={canDrag && !isArchived && !busy}
                      onDragStart={() => setDragging(row.id)}
                      onDragEnd={() => setDragging(null)}
                      onDragOver={(event) => {
                        if (dragging && !isArchived) event.preventDefault();
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        drop(row.id);
                        setDragging(null);
                      }}
                    >
                      <td className="px-2 py-3 text-slate-400 max-md:pt-3.5 max-md:align-top">
                        {canDrag && !isArchived ? (
                          <GripVertical className="size-4 cursor-grab" aria-label="Перетащите, чтобы поменять порядок" />
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          className={cn("text-left font-semibold", canManage ? "hover:text-primary" : "cursor-default", isArchived && "font-medium")}
                          onClick={() => {
                            if (!canManage) return;
                            setFormError(null);
                            setForm(formFromRow(row));
                          }}
                        >
                          {row.name}
                        </button>
                        <span className="block text-xs text-muted-foreground">
                          {isArchived
                            ? `в архиве с ${new Date(row.archivedAt!).toLocaleDateString("ru-RU")}`
                            : row.address || "адрес не указан"}
                          {!isArchived && row.phone ? ` · ${row.phone}` : ""}
                        </span>
                        {/* The kind is a column from 1024 px, the mark from 1280 px: at 1024 the table has no room for both. */}
                        <span className={cn("mt-1.5 flex flex-wrap items-center gap-1.5", mark ? "xl:hidden" : "lg:hidden")}>
                          <span className="inline-flex lg:hidden">
                            <KindBadge kind={row.kind} />
                          </span>
                          {mark}
                        </span>
                      </td>
                      <td className="hidden px-3 py-3 lg:table-cell">
                        <KindBadge kind={row.kind} />
                      </td>
                      <td className="hidden px-3 py-3 md:table-cell">
                        <Switch
                          checked={row.sellsHere}
                          disabled={locked}
                          onCheckedChange={(next) => toggle(row, "sellsHere", next)}
                          aria-label={`Продают здесь: ${row.name}`}
                        />
                      </td>
                      <td className="hidden px-3 py-3 md:table-cell">
                        <Switch
                          checked={row.botMentions}
                          disabled={locked}
                          onCheckedChange={(next) => toggle(row, "botMentions", next)}
                          aria-label={`Бот называет: ${row.name}`}
                        />
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums max-md:align-top">
                        {quantityFormat.format(row.quantity)}
                        {canSeeCost ? (
                          <span className="block text-xs text-muted-foreground md:hidden">
                            {value} {currencyLabel(currency)}
                            {row.unknownCost > 0 ? (
                              <span className="block text-[11px] text-amber-700">без цены: {quantityFormat.format(row.unknownCost)} шт.</span>
                            ) : null}
                          </span>
                        ) : null}
                      </td>
                      {canSeeCost ? (
                        <td className="hidden px-3 py-3 text-right tabular-nums md:table-cell">
                          {value}
                          {row.unknownCost > 0 ? (
                            <span className="block text-[11px] text-amber-700" title="Остаток введён без закупочной цены">
                              без цены: {quantityFormat.format(row.unknownCost)} шт.
                            </span>
                          ) : null}
                        </td>
                      ) : null}
                      <td className="hidden px-3 py-3 xl:table-cell">{mark}</td>
                      <td className="px-2 py-3 max-md:py-2.5 max-md:align-top">
                        {canManage ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="size-8 max-md:size-9" aria-label={`Действия: ${row.name}`} disabled={busy}>
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {isArchived ? (
                                <DropdownMenuItem onSelect={() => run(() => restoreWarehouse(row.id), `Точка «${row.name}» снова в работе.`)}>
                                  Вернуть из архива
                                </DropdownMenuItem>
                              ) : (
                                <>
                                  <DropdownMenuItem
                                    onSelect={() => {
                                      setFormError(null);
                                      setForm(formFromRow(row));
                                    }}
                                  >
                                    Изменить
                                  </DropdownMenuItem>
                                  {row.isMain ? null : (
                                    <DropdownMenuItem
                                      onSelect={() => run(() => setMainWarehouse(row.id), `Основная точка теперь «${row.name}».`)}
                                    >
                                      Сделать основной
                                    </DropdownMenuItem>
                                  )}
                                  {row.isMain ? null : (
                                    <>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        onSelect={() => run(() => archiveWarehouse(row.id), `Точка «${row.name}» в архиве.`)}
                                      >
                                        В архив
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                </>
                              )}
                              {!row.isMain && !row.hasDocuments ? (
                                <DropdownMenuItem
                                  className="text-red-600"
                                  onSelect={() => run(() => deleteWarehouse(row.id), `Точка «${row.name}» удалена.`)}
                                >
                                  Удалить
                                </DropdownMenuItem>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </td>
                    </tr>
                    <tr className={cn("md:hidden", !last && "border-b", isArchived && "bg-slate-50/60 text-muted-foreground")}>
                      <td />
                      <td colSpan={3} className="px-3 pb-2">
                        <div className="flex flex-wrap gap-x-5">
                          <label className="inline-flex min-h-9 items-center gap-2 text-xs">
                            <Switch
                              checked={row.sellsHere}
                              disabled={locked}
                              onCheckedChange={(next) => toggle(row, "sellsHere", next)}
                              aria-label={`Продают здесь: ${row.name}`}
                            />
                            Продают здесь
                          </label>
                          <label className="inline-flex min-h-9 items-center gap-2 text-xs">
                            <Switch
                              checked={row.botMentions}
                              disabled={locked}
                              onCheckedChange={(next) => toggle(row, "botMentions", next)}
                              aria-label={`Бот называет: ${row.name}`}
                            />
                            Бот называет
                          </label>
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* Phone: the header button is hidden there (it would sit alone on a second row) — the same action under the list. */}
        {canManage ? (
          <div className="border-t p-3 sm:hidden">
            <Button
              className="w-full"
              onClick={() => {
                setFormError(null);
                setForm(EMPTY_FORM);
              }}
            >
              <Plus />
              Добавить точку
            </Button>
          </div>
        ) : null}
      </Card>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50 px-3.5 py-3 text-sm text-blue-950">
          <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
          <p>
            <b>Основная точка</b> подставляется в новые документы и продажи по умолчанию.
            {canDrag ? " Перетащите строки — так же встанут колонки в «Остатках»." : ""}
          </p>
        </div>
        <div className="flex gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <p>
            Точку с документами нельзя удалить — история остатков сохраняется. «В архив» можно, когда на ней 0 штук и нет
            черновиков.
          </p>
        </div>
      </div>

      {form ? (
        <PointDialog
          form={form}
          onChange={setForm}
          onClose={() => setForm(null)}
          onSave={save}
          busy={busy}
          error={formError}
        />
      ) : null}
    </div>
  );
}
