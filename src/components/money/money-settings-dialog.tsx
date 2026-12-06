"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, Eye, EyeOff, Loader2, Lock, Pencil, Plus, Tags, Trash2, X } from "lucide-react";

import { PlaceDot, money } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/server/action";
import {
  deleteCategory,
  deleteMethod,
  loadMoneySettings,
  saveCategory,
  saveMethod,
  setCategoryHidden,
  setDeskShifts,
  setMethodHidden,
} from "@/modules/money/settings.actions";
import { PLACE_LABELS, type MoneyCategory, type MoneySettingsData, type PaymentMethod } from "@/modules/money/types";

type Tab = "categories" | "methods" | "desks";

const count = (value: number) => (value === 0 ? "нет операций" : String(value));

function RowActions({
  hidden,
  canDelete,
  onEdit,
  onHide,
  onDelete,
  busy,
}: {
  hidden: boolean;
  canDelete: boolean;
  onEdit?: () => void;
  /** Not given for a method that cannot be hidden (the till's). */
  onHide?: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  // A touch screen has no hover: there the buttons are always seen, and on a phone they are big enough for a finger.
  const button = "rounded p-1 text-muted-foreground transition-colors hover:bg-white hover:text-foreground disabled:opacity-40 max-md:p-[11px]";
  return (
    <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-md:-my-1.5 max-md:-mr-2 max-md:opacity-100 [@media(hover:none)]:opacity-100">
      {onEdit ? (
        <button type="button" className={button} onClick={onEdit} disabled={busy} aria-label="Изменить" title="Изменить">
          <Pencil className="size-3.5" />
        </button>
      ) : null}
      {onHide ? (
        <button type="button" className={button} onClick={onHide} disabled={busy} aria-label={hidden ? "Вернуть" : "Скрыть"} title={hidden ? "Вернуть" : "Скрыть"}>
          {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </button>
      ) : null}
      {canDelete ? (
        <button type="button" className={cn(button, "hover:text-red-600")} onClick={onDelete} disabled={busy} aria-label="Удалить" title="Удалить">
          <Trash2 className="size-3.5" />
        </button>
      ) : null}
    </span>
  );
}

function NameEditor({
  initial,
  placeholder,
  busy,
  onSave,
  onCancel,
  extra,
}: {
  initial: string;
  placeholder: string;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
  extra?: React.ReactNode;
}) {
  const [name, setName] = useState(initial);
  return (
    <form
      className="space-y-2 rounded-md border bg-white p-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(name);
      }}
    >
      <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={placeholder} autoFocus className="h-9" aria-label="Название" />
      {extra}
      <div className="flex justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          <X />
          Отмена
        </Button>
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
          Сохранить
        </Button>
      </div>
    </form>
  );
}

function CategoryColumn({
  direction,
  items,
  busy,
  run,
}: {
  direction: "in" | "out";
  items: MoneyCategory[];
  busy: boolean;
  run: (action: () => Promise<ActionResult<unknown>>) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const Icon = direction === "in" ? ArrowDownLeft : ArrowUpRight;
  return (
    <div className="rounded-lg border bg-slate-50/60 p-3">
      <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <span className={cn("flex size-6 items-center justify-center rounded-md", direction === "in" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600")}>
          <Icon className="size-3.5" />
        </span>
        {direction === "in" ? "Приход" : "Расход"}
      </h4>
      <div className="space-y-1">
        {items.map((item) =>
          editing === item.id ? (
            <NameEditor
              key={item.id}
              initial={item.name}
              placeholder="Название статьи"
              busy={busy}
              onCancel={() => setEditing(null)}
              onSave={(name) => run(async () => {
                const result = await saveCategory({ id: item.id, name, direction });
                if (result.ok) setEditing(null);
                return result;
              })}
            />
          ) : (
            <div key={item.id} className={cn("group flex items-center gap-2 rounded-md bg-white px-2.5 py-1.5 text-sm shadow-sm", item.hidden && "opacity-60")}>
              <span className={cn("line-clamp-2 min-w-0 flex-1", item.systemKey && "text-slate-500")}>{item.name}</span>
              {item.systemKey ? (
                <Lock className="size-3.5 shrink-0 text-slate-400" aria-label="Ставит система" />
              ) : (
                <>
                  {/* «нет операций» gives its place to the name on a phone: the bin beside it says the same. */}
                  <small className={cn("whitespace-nowrap text-xs text-muted-foreground", !item.hidden && item.operations === 0 && "max-md:hidden")}>
                    {item.hidden ? "скрыта" : count(item.operations)}
                  </small>
                  <RowActions
                    hidden={item.hidden}
                    canDelete={item.operations === 0}
                    busy={busy}
                    onEdit={() => setEditing(item.id)}
                    onHide={() => run(() => setCategoryHidden(item.id, !item.hidden))}
                    onDelete={() => run(() => deleteCategory(item.id))}
                  />
                </>
              )}
            </div>
          ),
        )}
        {editing === `new-${direction}` ? (
          <NameEditor
            initial=""
            placeholder={direction === "in" ? "Например: Аренда субарендатора" : "Например: Связь и интернет"}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={(name) => run(async () => {
              const result = await saveCategory({ name, direction });
              if (result.ok) setEditing(null);
              return result;
            })}
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(`new-${direction}`)}
            className="flex w-full items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-sm text-muted-foreground hover:border-primary/40 hover:text-primary"
          >
            <Plus className="size-3.5" />
            Статья {direction === "in" ? "прихода" : "расхода"}
          </button>
        )}
      </div>
    </div>
  );
}

function MethodColumn({
  place,
  items,
  balance,
  busy,
  run,
}: {
  place: PaymentMethod["place"];
  items: PaymentMethod[];
  balance: number;
  busy: boolean;
  run: (action: () => Promise<ActionResult<unknown>>) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [incomeOnly, setIncomeOnly] = useState(false);
  const hints = {
    cash: "Касса у каждой точки своя.",
    cashless: "Карта, переводы и кошельки — всё в одном остатке.",
    bank: "Банк: оплаты по реквизитам, аренда, налоги.",
  };
  const open = (id: string, value: boolean) => {
    setEditing(id);
    setIncomeOnly(value);
  };
  const incomeToggle = (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <input type="checkbox" checked={incomeOnly} onChange={(event) => setIncomeOnly(event.target.checked)} className="accent-[hsl(var(--primary))]" />
      Только приход (терминал, QR)
    </label>
  );
  return (
    <div className="rounded-lg border bg-slate-50/60 p-3">
      <h4 className="flex items-center gap-2 text-sm font-semibold">
        <PlaceDot place={place} />
        {PLACE_LABELS[place]}
        <span className="ml-auto tabular-nums text-muted-foreground">{money(balance)}</span>
      </h4>
      <p className="mb-2 mt-1 text-xs text-muted-foreground">{hints[place]}</p>
      <div className="space-y-1">
        {items.map((item) =>
          editing === item.id ? (
            <NameEditor
              key={item.id}
              initial={item.name}
              placeholder="Название способа"
              busy={busy}
              extra={incomeToggle}
              onCancel={() => setEditing(null)}
              onSave={(name) => run(async () => {
                const result = await saveMethod({ id: item.id, name, place: item.place === "bank" ? "bank" : "cashless", incomeOnly });
                if (result.ok) setEditing(null);
                return result;
              })}
            />
          ) : (
            <div key={item.id} className={cn("group flex items-center gap-2 rounded-md bg-white px-2.5 py-1.5 text-sm shadow-sm", item.hidden && "opacity-60")}>
              <span className="line-clamp-2 min-w-0 flex-1">{item.name}</span>
              {item.incomeOnly ? (
                <span className="whitespace-nowrap rounded bg-amber-50 px-1.5 text-[11px] font-medium text-amber-700">только приход</span>
              ) : null}
              {item.forTill ? (
                <span className="rounded bg-blue-50 px-1.5 text-[11px] font-medium text-blue-700" title="Этим способом касса принимает безналичную оплату — его нельзя скрыть или удалить">
                  касса
                </span>
              ) : null}
              {item.place === "cash" ? (
                <>
                  <small className="text-xs text-muted-foreground">{count(item.operations)}</small>
                  <Lock className="size-3.5 text-slate-400" aria-label="Системный способ" />
                </>
              ) : (
                <>
                  <small
                    className={cn(
                      "whitespace-nowrap text-xs text-muted-foreground",
                      !item.hidden && item.operations === 0 && !item.forTill && "max-md:hidden",
                    )}
                  >
                    {item.hidden ? "скрыт" : count(item.operations)}
                  </small>
                  <RowActions
                    hidden={item.hidden}
                    canDelete={item.operations === 0 && !item.forTill}
                    busy={busy}
                    onEdit={() => open(item.id, item.incomeOnly)}
                    onHide={item.forTill ? undefined : () => run(() => setMethodHidden(item.id, !item.hidden))}
                    onDelete={() => run(() => deleteMethod(item.id))}
                  />
                </>
              )}
            </div>
          ),
        )}
        {place !== "cash" ? (
          editing === `new-${place}` ? (
            <NameEditor
              initial=""
              placeholder={place === "cashless" ? "Например: Мбанк, Оптима" : "Например: Банковский перевод"}
              busy={busy}
              extra={incomeToggle}
              onCancel={() => setEditing(null)}
              onSave={(name) => run(async () => {
                const result = await saveMethod({ name, place, incomeOnly });
                if (result.ok) setEditing(null);
                return result;
              })}
            />
          ) : (
            <button
              type="button"
              onClick={() => open(`new-${place}`, false)}
              className="flex w-full items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-sm text-muted-foreground hover:border-primary/40 hover:text-primary"
            >
              <Plus className="size-3.5" />
              Способ оплаты
            </button>
          )
        ) : null}
      </div>
    </div>
  );
}

export function MoneySettingsDialog({ onClose }: { onClose: (changed: boolean) => void }) {
  const [tab, setTab] = useState<Tab>("categories");
  const [data, setData] = useState<MoneySettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, startTransition] = useTransition();

  const reload = useCallback(async () => {
    const result = await loadMoneySettings();
    if (result.ok) setData(result.data);
    else setError(result.error);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  function run(action: () => Promise<ActionResult<unknown>>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) return setError(result.error);
      setChanged(true);
      await reload();
    });
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "categories", label: "Статьи" },
    { id: "methods", label: "Способы оплаты" },
    { id: "desks", label: "Кассы и смены" },
  ];
  const foot = {
    categories: "Статью с операциями нельзя удалить — только скрыть. Статьи с замком система ставит сама.",
    methods: "У способа нет своего остатка: деньги лежат в одном из трёх мест. Сколько прошло через способ — в «Итогах месяца».",
    desks: "По сменам: кассир принимает и выдаёт деньги только в открытой смене, при закрытии пересчитывает кассу.",
  }[tab];

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(changed)}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Tags className="size-5 text-primary" />
            Статьи и способы оплаты
          </DialogTitle>
          <DialogDescription>Статья — за что деньги. Способ оплаты — как платили и куда легли деньги.</DialogDescription>
        </DialogHeader>
        {/* On a phone the three tabs fit with less padding; if they still do not, the strip scrolls sideways.
            shrink-0: a scrolling strip would otherwise be squeezed when the dialog is at its full height. */}
        <div className="flex shrink-0 gap-1 border-b px-2 max-sm:overflow-x-auto max-sm:overflow-y-hidden sm:px-5">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                "-mb-px shrink-0 whitespace-nowrap border-b-2 px-2 py-2.5 text-sm font-medium transition-colors max-sm:mb-0 sm:px-3",
                tab === item.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <DialogBody>
          {error ? (
            <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
          {!data ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Загружаем…
            </div>
          ) : tab === "categories" ? (
            <div className="grid gap-4 md:grid-cols-2">
              {(["in", "out"] as const).map((direction) => (
                <CategoryColumn key={direction} direction={direction} items={data.categories.filter((item) => item.direction === direction)} busy={busy} run={run} />
              ))}
            </div>
          ) : tab === "methods" ? (
            <div className="grid gap-4 md:grid-cols-3">
              {(["cash", "cashless", "bank"] as const).map((place) => (
                <MethodColumn
                  key={place}
                  place={place}
                  items={data.methods.filter((item) => item.place === place)}
                  balance={data.balances[place]}
                  busy={busy}
                  run={run}
                />
              ))}
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {data.desks.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Точек пока нет.</p> : null}
              {data.desks.map((desk) => (
                <div key={desk.warehouseId} className="flex items-center gap-3 px-4 py-3 text-sm">
                  <PlaceDot place="cash" />
                  <div className="min-w-0 flex-1">
                    <b className="line-clamp-2 font-medium [overflow-wrap:anywhere]">
                      {desk.warehouseName}
                      {desk.archived ? <span className="ml-1 text-xs font-normal text-muted-foreground">(в архиве)</span> : null}
                    </b>
                    <span className="text-xs text-muted-foreground">
                      в кассе {money(desk.balance)}
                      {desk.shiftOpen ? " · смена открыта" : ""}
                    </span>
                  </div>
                  <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{desk.shiftsEnabled ? "По сменам" : "Без смен"}</span>
                  <Switch
                    checked={desk.shiftsEnabled}
                    disabled={busy || desk.archived}
                    onCheckedChange={(checked) => run(() => setDeskShifts(desk.warehouseId, checked))}
                    aria-label={`По сменам: ${desk.warehouseName}`}
                  />
                </div>
              ))}
            </div>
          )}
        </DialogBody>
        <DialogFooter className="items-center">
          <span className="mr-auto text-xs text-muted-foreground">{foot}</span>
          <Button onClick={() => onClose(changed)} disabled={busy}>
            Готово
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
