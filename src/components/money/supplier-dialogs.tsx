"use client";

import { useEffect, useState, useTransition } from "react";
import { ArrowDownLeft, ArrowUpRight, Loader2, Truck } from "lucide-react";

import { Field, SumInput, dayMonth, money, typedSum } from "@/components/money/money-parts";
import { PaySelect, payHint } from "@/components/money/operation-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { loadSupplierPayForm, paySupplier, saveSupplier } from "@/modules/money/suppliers.actions";
import { operationNumber, type SupplierCard, type SupplierInput, type SupplierPayForm } from "@/modules/money/types";

// «30 000», «1 250,50»: the same look as the typed sums; the server reads spaces and the comma.
const amountFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const amountText = (value: number) => amountFormat.format(Math.round(value * 100) / 100).replace(/\s/g, " ");

/** «Оплата поставщику» and «Поставщик вернул деньги». */
export function SupplierPayDialog({
  supplierId,
  documentId,
  currency,
  initialMode = "pay",
  onClose,
  onDone,
}: {
  supplierId: string;
  documentId?: string | null;
  currency: string;
  initialMode?: "pay" | "refund";
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const unit = currencyLabel(currency);
  const [form, setForm] = useState<SupplierPayForm | null>(null);
  const [mode, setMode] = useState<"pay" | "refund">(initialMode);
  const [amount, setAmount] = useState("");
  const [pay, setPay] = useState("");
  const [opDate, setOpDate] = useState("");
  const [comment, setComment] = useState("");
  const [linked, setLinked] = useState<string | null>(documentId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let alive = true;
    loadSupplierPayForm(supplierId, documentId).then((result) => {
      if (!alive) return;
      if (!result.ok) return setError(result.error);
      const data = result.data;
      setForm(data);
      setOpDate(data.today);
      const bank = data.payOptions.find((option) => option.place === "bank");
      setPay((bank ?? data.payOptions.find((option) => option.place === "cash" && !option.needsShift) ?? data.payOptions[0])?.value ?? "");
      const first = data.document ? data.document.unpaid : (data.due[0]?.amount ?? 0);
      if (initialMode === "pay" && first > 0) setAmount(amountText(first));
    });
    return () => {
      alive = false;
    };
  }, [supplierId, documentId, initialMode]);

  const sum = typedSum(amount);
  const options = form ? (mode === "pay" ? form.payOptions : form.refundOptions) : [];
  const option = options.find((item) => item.value === pay);
  const after = form && sum > 0 ? Math.round((form.debt + (mode === "pay" ? -sum : sum)) * 100) / 100 : null;

  // «ПР-0041», «ПР-0041 и ПР-0045 · весь долг»: what the sum covers, oldest first.
  const chips: Array<{ label: string; sub: string; amount: number; documentId: string | null }> = [];
  if (form && mode === "pay") {
    if (form.document && form.document.unpaid > 0) {
      chips.push({ label: form.document.label, sub: `${money(form.document.unpaid)} · не оплачено`, amount: form.document.unpaid, documentId: form.document.id });
    }
    let running = 0;
    const labels: string[] = [];
    form.due.forEach((item, index) => {
      running += item.amount;
      labels.push(item.label);
      const last = index === form.due.length - 1;
      if (index < 2 || last) {
        const label = labels.length <= 2 ? labels.join(" и ") : `${labels[0]} … ${labels[labels.length - 1]}`;
        chips.push({
          label,
          sub: `${money(running)}${last ? " · весь долг" : item.dueOn ? ` · ${item.overdue ? "просрочен с" : "до"} ${dayMonth(item.dueOn, form.today)}` : ""}`,
          amount: Math.round(running * 100) / 100,
          documentId: labels.length === 1 ? item.documentId : null,
        });
      }
    });
  }
  const uniqueChips = chips.filter((chip, index) => chips.findIndex((other) => other.amount === chip.amount && other.label === chip.label) === index);
  const linkedLabel = !form || !linked ? null : form.document?.id === linked ? form.document.label : (form.due.find((item) => item.documentId === linked)?.label ?? null);

  function changeMode(next: "pay" | "refund") {
    setMode(next);
    setError(null);
    if (next === "refund") {
      setAmount("");
      setLinked(null);
    }
    const nextOptions = form ? (next === "pay" ? form.payOptions : form.refundOptions) : [];
    if (!nextOptions.some((item) => item.value === pay)) setPay(nextOptions[0]?.value ?? "");
  }

  function submit() {
    if (!form) return;
    setError(null);
    if (!(sum > 0)) return setError("Укажите сумму больше нуля.");
    if (!pay) return setError(mode === "pay" ? "Выберите, чем платите." : "Выберите, куда пришли деньги.");
    startTransition(async () => {
      const result = await paySupplier({
        supplierId,
        mode,
        amount,
        pay: pay as SupplierPayForm["payOptions"][number]["value"],
        opDate,
        comment,
        documentId: mode === "pay" ? linked : null,
      });
      if (!result.ok) return setError(result.error);
      onDone(
        mode === "pay"
          ? `Оплата № ${operationNumber(result.data.number)}: ${money(sum)} ${unit} поставщику «${form.supplierName}».`
          : `Возврат денег № ${operationNumber(result.data.number)}: ${money(sum)} ${unit} от «${form.supplierName}».`,
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className={cn("flex size-8 items-center justify-center rounded-lg", mode === "pay" ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-700")}>
              {mode === "pay" ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}
            </span>
            {mode === "pay" ? "Оплата поставщику" : "Поставщик вернул деньги"}
          </DialogTitle>
          <DialogDescription>
            {form ? `${form.supplierName} · ${form.debt >= 0 ? `долг ${money(form.debt)} ${unit}` : `должен нам ${money(-form.debt)} ${unit}`}` : "Загружаем…"}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          {!form && !error ? (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Считаем долг…
            </div>
          ) : null}
          {form ? (
            <>
              <div className="inline-flex rounded-lg border bg-slate-50 p-1">
                {(
                  [
                    ["pay", "Платим"],
                    ["refund", "Вернул деньги"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => changeMode(id)}
                    className={cn(
                      "rounded-md px-3 py-1 text-sm transition-colors",
                      mode === id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Field label="Сумма">
                <SumInput
                  value={amount}
                  onChange={(value) => {
                    setAmount(value);
                    // Opened from a receipt: any sum is still paid for it (the rest goes to the oldest debt).
                    setLinked(documentId ?? null);
                  }}
                  unit={unit}
                  autoFocus
                  label="Сумма"
                />
              </Field>
              {uniqueChips.length > 0 ? (
                <div className="-mt-2 flex flex-wrap gap-2">
                  {uniqueChips.map((chip) => {
                    const on = Math.abs(sum - chip.amount) < 0.005;
                    return (
                      <button
                        key={`${chip.label}-${chip.amount}`}
                        type="button"
                        onClick={() => {
                          setAmount(amountText(chip.amount));
                          setLinked(chip.documentId);
                        }}
                        className={cn(
                          "rounded-lg border px-2.5 py-1 text-left text-xs transition-colors",
                          on ? "border-primary bg-primary/5 text-primary" : "hover:border-primary/40",
                        )}
                      >
                        <b className="font-semibold">{chip.label}</b>
                        <small className="ml-1 text-muted-foreground">{chip.sub}</small>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {mode === "pay" && linkedLabel ? (
                <p className="-mt-2 text-xs text-muted-foreground">
                  Оплата по {linkedLabel}: сначала закроет её, остаток — самые старые долги.
                </p>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={mode === "pay" ? "Чем платим" : "Куда пришли деньги"} hint={payHint(option, mode === "pay", unit)}>
                  <PaySelect options={options} value={pay} onChange={setPay} outgoing={mode === "pay"} />
                </Field>
                <Field label="Дата">
                  <Input type="date" value={opDate} max={form.today} onChange={(event) => setOpDate(event.target.value)} aria-label="Дата" />
                </Field>
              </div>
              <Field label="Комментарий">
                <Input
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  placeholder={mode === "pay" ? "Например: платёжка № 118" : "Например: вернули за брак по акту"}
                  aria-label="Комментарий"
                />
              </Field>
              <div className="rounded-lg border bg-slate-50 px-4 py-2">
                <div className="flex justify-between py-1">
                  <span className="text-muted-foreground">Долг сейчас</span>
                  <b className="tabular-nums">{money(form.debt)}</b>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-muted-foreground">{mode === "pay" ? "Оплата" : "Вернул деньги"}</span>
                  <b className={cn("tabular-nums", mode === "pay" ? "text-emerald-700" : "text-red-600")}>
                    {sum > 0 ? `${mode === "pay" ? "−" : "+"}${money(sum)}` : "—"}
                  </b>
                </div>
                <div className="mt-1 flex justify-between border-t py-1.5 font-semibold">
                  <span>{after !== null && after < 0 ? "Поставщик будет должен нам" : "Долг после"}</span>
                  <b className="tabular-nums">{after === null ? "—" : money(Math.abs(after))}</b>
                </div>
              </div>
              {mode === "pay" && after !== null && after < 0 ? (
                <p className="text-xs text-amber-700">Сумма больше долга: разница станет авансом — следующая приёмка закроет её.</p>
              ) : null}
            </>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy || !form}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {mode === "pay" ? `Оплатить${sum > 0 ? ` ${money(sum)} ${unit}` : ""}` : "Записать возврат"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Add or change a supplier. */
export function SupplierFormDialog({
  supplier,
  today,
  onClose,
  onDone,
}: {
  supplier: SupplierCard | null;
  today: string;
  onClose: () => void;
  onDone: (id: string, text: string) => void;
}) {
  const [input, setInput] = useState<SupplierInput>({
    id: supplier?.id ?? null,
    name: supplier?.name ?? "",
    phone: supplier?.phone ?? "",
    contact: supplier?.contact ?? "",
    paymentDays: supplier?.paymentDays === null || supplier?.paymentDays === undefined ? "" : String(supplier.paymentDays),
    details: supplier?.details ?? "",
    comment: supplier?.comment ?? "",
    openingDebt: supplier && supplier.openingDebt > 0 ? amountText(supplier.openingDebt) : "",
    openingDebtOn: supplier?.openingDebtOn ?? today,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const set = (patch: Partial<SupplierInput>) => setInput((current) => ({ ...current, ...patch }));

  function submit() {
    setError(null);
    if (!input.name.trim()) return setError("Укажите название поставщика.");
    startTransition(async () => {
      const result = await saveSupplier(input);
      if (!result.ok) return setError(result.error);
      onDone(result.data.id, supplier ? `Поставщик «${input.name.trim()}» сохранён.` : `Поставщик «${input.name.trim()}» добавлен.`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Truck className="size-5 text-primary" />
            {supplier ? "Поставщик" : "Новый поставщик"}
          </DialogTitle>
          <DialogDescription>Долг считается сам по приёмкам и оплатам. Начальный долг — то, что были должны до начала учёта.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            className="space-y-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Field label="Название">
              <Input value={input.name} onChange={(event) => set({ name: event.target.value })} placeholder="ОсОО «Текстиль Ош» или имя" autoFocus aria-label="Название" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Телефон">
                <Input value={input.phone} onChange={(event) => set({ phone: event.target.value })} placeholder="+996 555 41-22-10" aria-label="Телефон" />
              </Field>
              <Field label="Контактное лицо">
                <Input value={input.contact} onChange={(event) => set({ contact: event.target.value })} placeholder="Улан, менеджер" aria-label="Контактное лицо" />
              </Field>
            </div>
            <Field label="Отсрочка, дней" hint="Сколько дней после приёмки можно не платить. Пусто — платим сразу.">
              <Input
                value={input.paymentDays}
                onChange={(event) => set({ paymentDays: event.target.value.replace(/\D/g, "").slice(0, 3) })}
                inputMode="numeric"
                placeholder="14"
                className="w-32"
                aria-label="Отсрочка, дней"
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Начальный долг" hint="Сколько были должны до начала учёта.">
                <Input
                  value={input.openingDebt}
                  onChange={(event) => set({ openingDebt: event.target.value.replace(/[^\d\s.,]/g, "") })}
                  inputMode="decimal"
                  placeholder="0"
                  aria-label="Начальный долг"
                />
              </Field>
              <Field label="На дату">
                <Input
                  type="date"
                  value={input.openingDebtOn}
                  max={today}
                  onChange={(event) => set({ openingDebtOn: event.target.value })}
                  aria-label="Дата начального долга"
                  disabled={!(typedSum(input.openingDebt || "0") > 0)}
                />
              </Field>
            </div>
            <Field label="Реквизиты">
              <Textarea value={input.details} onChange={(event) => set({ details: event.target.value })} placeholder="ИНН, банк, расчётный счёт" rows={3} aria-label="Реквизиты" />
            </Field>
            <Field label="Комментарий">
              <Textarea value={input.comment} onChange={(event) => set({ comment: event.target.value })} placeholder="Что возим, условия" rows={2} aria-label="Комментарий" />
            </Field>
            {error ? (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                {error}
              </p>
            ) : null}
            <button type="submit" className="hidden" />
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {supplier ? "Сохранить" : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
