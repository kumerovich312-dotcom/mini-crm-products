"use client";

import { useState, useTransition } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Info, Loader2 } from "lucide-react";

import { Field, PlaceDot, SumInput, money, typedSum } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { createOperation } from "@/modules/money/money.actions";
import {
  PLACE_LABELS,
  operationNumber,
  type OperationFormData,
  type OperationKind,
  type PayOption,
  type PayRef,
  type PlaceRef,
} from "@/modules/money/types";

const KIND_TABS: Array<{ kind: OperationKind; label: string; icon: typeof ArrowDownLeft; tone: string }> = [
  { kind: "in", label: "Приход", icon: ArrowDownLeft, tone: "text-emerald-700" },
  { kind: "out", label: "Расход", icon: ArrowUpRight, tone: "text-red-600" },
  { kind: "transfer", label: "Перевод", icon: ArrowLeftRight, tone: "text-blue-700" },
];

/** Options of «Способ оплаты», by the place the money goes to. */
export function PaySelect({
  options,
  value,
  onChange,
  outgoing,
  label = "Способ оплаты",
}: {
  options: PayOption[];
  value: string;
  onChange: (value: PayRef) => void;
  outgoing: boolean;
  label?: string;
}) {
  const groups: Array<{ place: PayOption["place"]; title: string; items: PayOption[] }> = (["cash", "cashless", "bank"] as const)
    .map((place) => {
      const items = options.filter((option) => option.place === place);
      const balance = place === "cash" ? null : (items.find((item) => item.balance !== null)?.balance ?? null);
      const title = place === "cash" ? "Наличные — касса точки" : `${PLACE_LABELS[place]}${balance !== null ? ` · ${money(balance)}` : ""}`;
      return { place, title, items };
    })
    .filter((group) => group.items.length > 0);
  return (
    <select className={selectClassName} value={value} onChange={(event) => onChange(event.target.value as PayRef)} aria-label={label}>
      {!value ? <option value="">Выберите</option> : null}
      {groups.map((group) => (
        <optgroup key={group.place} label={group.title}>
          {group.items.map((option) => {
            const blocked = (outgoing && option.incomeOnly) || option.needsShift;
            const note = option.needsShift ? " — смена не открыта" : outgoing && option.incomeOnly ? " — только приход" : "";
            return (
              <option key={option.value} value={option.value} disabled={blocked}>
                {option.label}
                {option.place === "cash" && option.balance !== null ? ` · ${money(option.balance)}` : ""}
                {note}
              </option>
            );
          })}
        </optgroup>
      ))}
    </select>
  );
}

/** Where the money of the chosen option lies — the method itself has no balance. */
export function payHint(option: PayOption | undefined, outgoing: boolean, unit: string) {
  if (!option) return null;
  const where =
    option.place === "cash"
      ? `${outgoing ? "Из кассы" : "В кассу"} точки «${option.label}»`
      : option.place === "cashless"
        ? `${outgoing ? "С безналичных" : "В безналичные"}`
        : `${outgoing ? "С расчётного счёта" : "На расчётный счёт"}`;
  return (
    <span className="flex items-center gap-1.5">
      <PlaceDot place={option.place} />
      {where}
      {option.balance !== null ? ` · там ${money(option.balance)} ${unit}` : ""}
    </span>
  );
}

export function OperationDialog({
  form,
  currency,
  initialKind,
  onClose,
  onDone,
}: {
  form: OperationFormData;
  currency: string;
  initialKind: OperationKind;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const unit = currencyLabel(currency);
  const [kind, setKind] = useState<OperationKind>(initialKind === "transfer" && !form.canTransfer ? "in" : initialKind);
  const [amount, setAmount] = useState("");
  const [pay, setPay] = useState<string>(form.defaultPay ?? "");
  const [categoryId, setCategoryId] = useState("");
  const [opDate, setOpDate] = useState(form.today);
  const [counterparty, setCounterparty] = useState("");
  const [comment, setComment] = useState("");
  const firstDesk = form.placeOptions.find((option) => option.place === "cash")?.value ?? "";
  const ownDesk = form.defaultPay?.startsWith("cash:") ? form.defaultPay : null;
  const [from, setFrom] = useState<string>(ownDesk ?? firstDesk);
  const [to, setTo] = useState<string>("place:bank");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  const outgoing = kind === "out";
  const categories = form.categories.filter((category) => category.direction === kind);
  const payOption = form.payOptions.find((option) => option.value === pay);
  const sum = typedSum(amount);
  const fromOption = form.placeOptions.find((option) => option.value === from);

  function changeKind(next: OperationKind) {
    setKind(next);
    setCategoryId("");
    setError(null);
    const current = form.payOptions.find((option) => option.value === pay);
    if (next === "out" && current?.incomeOnly) setPay(form.defaultPay ?? "");
  }

  function submit() {
    setError(null);
    if (!(sum > 0)) return setError("Укажите сумму больше нуля.");
    if (kind !== "transfer" && !pay) return setError("Выберите способ оплаты.");
    if (kind !== "transfer" && !categoryId) return setError("Выберите статью.");
    if (kind === "transfer" && from === to) return setError("Откуда и куда — одно и то же место.");
    startTransition(async () => {
      const result = await createOperation({
        kind,
        amount,
        opDate,
        pay: kind === "transfer" ? null : (pay as PayRef),
        categoryId: kind === "transfer" ? null : categoryId,
        from: kind === "transfer" ? (from as PlaceRef) : null,
        to: kind === "transfer" ? (to as PlaceRef) : null,
        counterparty: kind === "out" ? counterparty : null,
        comment,
      });
      if (!result.ok) return setError(result.error);
      const label = KIND_TABS.find((tab) => tab.kind === kind)!.label;
      onDone(`${label} № ${operationNumber(result.data.number)} на ${money(sum)} ${unit} проведён.`);
    });
  }

  const tab = KIND_TABS.find((item) => item.kind === kind)!;
  const Icon = tab.icon;
  const button = `Провести ${tab.label.toLowerCase()}${sum > 0 ? ` · ${money(sum)} ${unit}` : ""}`;
  const someIncomeOnly = outgoing && form.payOptions.some((option) => option.incomeOnly && option.place !== "cash");

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className={cn("flex size-8 items-center justify-center rounded-lg bg-slate-100", tab.tone)}>
              <Icon className="size-4" />
            </span>
            Новая операция
          </DialogTitle>
          <DialogDescription>Деньги изменятся сразу после «Провести».</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {/* A phone: the kinds take the whole width, like the fields under them. */}
          <div className="flex rounded-lg border bg-slate-50 p-1 sm:inline-flex">
            {KIND_TABS.filter((item) => item.kind !== "transfer" || form.canTransfer).map((item) => (
              <button
                key={item.kind}
                type="button"
                onClick={() => changeKind(item.kind)}
                className={cn(
                  "flex-1 rounded-md px-4 py-1.5 text-sm font-medium transition-colors sm:flex-none",
                  kind === item.kind ? cn("bg-white shadow-sm", item.tone) : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <Field label="Сумма">
            <SumInput value={amount} onChange={setAmount} unit={unit} autoFocus label="Сумма" />
          </Field>

          {kind === "transfer" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Откуда"
                hint={fromOption ? `Там ${money(fromOption.balance)} ${unit}` : null}
              >
                <select className={selectClassName} value={from} onChange={(event) => setFrom(event.target.value)} aria-label="Откуда">
                  {form.placeOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label} · {money(option.balance)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Куда">
                <select className={selectClassName} value={to} onChange={(event) => setTo(event.target.value)} aria-label="Куда">
                  {form.placeOptions.map((option) => (
                    <option key={option.value} value={option.value} disabled={option.value === from}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Способ оплаты"
                hint={
                  <>
                    {payHint(payOption, outgoing, unit)}
                    {someIncomeOnly ? <span className="mt-0.5 block">Карта (терминал) и QR — только для прихода.</span> : null}
                  </>
                }
              >
                <PaySelect options={form.payOptions} value={pay} onChange={setPay} outgoing={outgoing} />
              </Field>
              <Field label="Статья">
                <select className={selectClassName} value={categoryId} onChange={(event) => setCategoryId(event.target.value)} aria-label="Статья">
                  <option value="">Выберите статью</option>
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Дата">
              <Input type="date" value={opDate} max={form.today} onChange={(event) => setOpDate(event.target.value)} aria-label="Дата" />
            </Field>
            {kind === "out" ? (
              <Field label="Кому (необязательно)">
                <Input
                  value={counterparty}
                  onChange={(event) => setCounterparty(event.target.value)}
                  placeholder="Сотрудник, арендодатель"
                  list="money-people"
                  aria-label="Кому"
                />
                <datalist id="money-people">
                  {form.people.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </Field>
            ) : null}
          </div>
          <Field label="Комментарий">
            <Input
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder={kind === "transfer" ? "Например: сдали выручку в банк" : kind === "in" ? "Например: продажи до 15:00" : "Например: такси, привоз с Дордоя"}
              aria-label="Комментарий"
            />
          </Field>
          {kind === "out" ? (
            <p className="text-xs text-muted-foreground">Оплата поставщику — из карточки поставщика: так уменьшается его долг.</p>
          ) : null}
          <div className="flex gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2.5 text-sm text-blue-900">
            <Info className="mt-0.5 size-4 shrink-0" />
            <span>Ошиблись — операцию можно отменить, исправить нельзя. Так в кассе всегда видно, что было на самом деле.</span>
          </div>
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy} className={kind === "out" ? "bg-red-600 hover:bg-red-700" : undefined}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
