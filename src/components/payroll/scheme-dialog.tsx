"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Coins, Loader2, Lock, Pencil, Plus, Trash2, X } from "lucide-react";

import { amountText, money, schemeLines, schemeShort } from "@/components/payroll/payroll-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { deleteScheme, saveScheme } from "@/modules/payroll/payroll.actions";
import { monthLower, monthName, monthSince, previousMonth, type SalaryTabData, type SalesBase, type SchemeFormData } from "@/modules/payroll/types";

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const typed = (value: string) => {
  const text = value.replace(/[\s  %]/g, "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : 0;
};
const clean = (value: string) => value.replace(/[^\d\s.,]/g, "");

function Part({
  on,
  onToggle,
  title,
  hint,
  children,
}: {
  on: boolean;
  onToggle: () => void;
  title: string;
  hint: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("flex gap-3 rounded-xl border p-3", on ? "border-blue-300 bg-blue-50/40" : "border-border")}>
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={title}
        onClick={onToggle}
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border",
          on ? "border-primary bg-primary text-white" : "border-slate-300 bg-white",
        )}
      >
        {on ? <Check className="size-3.5" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onToggle} className={cn("text-left text-sm font-semibold", !on && "text-slate-600")}>
          {title}
        </button>
        <p className="text-xs text-muted-foreground">{hint}</p>
        {on && children ? <div className="mt-2.5 flex flex-wrap items-center gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

function UnitInput({ value, onChange, unit, label, width = "w-36", autoFocus }: { value: string; onChange: (value: string) => void; unit: string; label: string; width?: string; autoFocus?: boolean }) {
  return (
    <div className={cn("flex h-9 items-center rounded-md border border-input bg-white px-2.5 shadow-sm focus-within:ring-2 focus-within:ring-ring", width)}>
      <input
        value={value}
        onChange={(event) => onChange(clean(event.target.value))}
        inputMode="decimal"
        aria-label={label}
        autoFocus={autoFocus}
        placeholder="0"
        className="min-w-0 flex-1 bg-transparent text-sm font-semibold tabular-nums outline-none placeholder:text-slate-300"
      />
      <span className="pl-1.5 text-xs text-muted-foreground">{unit}</span>
    </div>
  );
}

/** «Как платим — …»: the parts of the scheme and the month it works from. */
export function SchemeDialog({ form, unit, onClose, onSaved }: { form: SchemeFormData; unit: string; onClose: () => void; onSaved: (text: string) => void }) {
  const base = form.scheme;
  const [validFrom, setValidFrom] = useState(form.defaultMonth);
  const [useMonthly, setUseMonthly] = useState(Boolean(base?.monthly));
  const [monthly, setMonthly] = useState(base?.monthly ? amountText(base.monthly) : "");
  const [useDay, setUseDay] = useState(Boolean(base?.dayRate));
  const [dayRate, setDayRate] = useState(base?.dayRate ? amountText(base.dayRate) : "");
  const [usePercent, setUsePercent] = useState(Boolean(base?.percent));
  const [percent, setPercent] = useState(base?.percent ? String(base.percent).replace(".", ",") : "");
  const [percentBase, setPercentBase] = useState<"point" | "all">(base?.percentBase ?? "point");
  const [pointId, setPointId] = useState(base?.percentPointId ?? form.defaultPointId ?? form.points[0]?.id ?? "");
  const [categoryId, setCategoryId] = useState(base?.percentCategoryId ?? form.defaultCategoryId ?? "");
  const [useSales, setUseSales] = useState(Boolean(base?.salesPercent));
  const [salesPercent, setSalesPercent] = useState(base?.salesPercent ? String(base.salesPercent).replace(".", ",") : "");
  const [salesBase, setSalesBase] = useState<SalesBase>(base?.salesBase ?? "amount");
  const [usePieces, setUsePieces] = useState(Boolean(base?.pieces.length));
  const [pieces, setPieces] = useState<Array<{ name: string; rate: string }>>(
    base?.pieces.length ? base.pieces.map((piece) => ({ name: piece.name, rate: amountText(piece.rate) })) : [{ name: "", rate: "" }],
  );
  const [advance, setAdvance] = useState(base?.advance ? amountText(base.advance) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  const existingFrom = base && base.validFrom === validFrom ? base.validFrom : null;
  const example =
    (useMonthly ? typed(monthly) : 0) +
    (useDay ? typed(dayRate) * 24 : 0) +
    (usePercent ? (typed(percent) * 1_000_000) / 100 : 0) +
    (useSales ? (typed(salesPercent) * 300_000) / 100 : 0);
  const exampleParts = [
    useDay ? "24 выхода" : null,
    usePercent ? "1 млн выручки" : null,
    useSales ? (salesBase === "margin" ? "300 тыс. наценки своих продаж" : "300 тыс. своих продаж") : null,
  ].filter(Boolean);
  const earliest = form.months[0];

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await saveScheme({
        employeeId: form.employeeId,
        validFrom,
        monthly: useMonthly ? monthly : "",
        dayRate: useDay ? dayRate : "",
        percent: usePercent ? percent : "",
        percentBase,
        percentPointId: percentBase === "point" ? pointId : null,
        percentCategoryId: categoryId || null,
        salesPercent: useSales ? salesPercent : "",
        salesBase,
        pieces: usePieces ? pieces : [],
        advance,
      });
      if (!result.ok) return setError(result.error);
      onSaved(`Схема оплаты сохранена: действует ${monthSince(validFrom)}.`);
    });
  }

  function remove() {
    if (!existingFrom) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteScheme(form.employeeId, existingFrom);
      if (!result.ok) return setError(result.error);
      onSaved(`Схема ${monthSince(existingFrom)} удалена.`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className="flex size-8 items-center justify-center rounded-lg bg-blue-50 text-primary">
              <Coins className="size-4" />
            </span>
            Как платим — {form.employeeName}
          </DialogTitle>
          <DialogDescription>Части складываются. Можно выбрать одну или несколько.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-2 text-sm">
          <Part
            on={useMonthly}
            onToggle={() => setUseMonthly(!useMonthly)}
            title="Оклад в месяц"
            hint="полный месяц — весь оклад; дни «без оплаты», приём и увольнение в середине месяца — пропорционально дням"
          >
            <UnitInput value={monthly} onChange={setMonthly} unit={unit} label="Оклад в месяц" autoFocus />
          </Part>
          <Part on={useDay} onToggle={() => setUseDay(!useDay)} title="За выход" hint="ставка × выходы по табелю">
            <UnitInput value={dayRate} onChange={setDayRate} unit={unit} label="За выход" autoFocus />
          </Part>
          <Part
            on={usePercent}
            onToggle={() => setUsePercent(!usePercent)}
            title="Процент от выручки"
            hint="выручка — приходы по выбранной статье (наличные, карта, MKassa…) из кассы"
          >
            <UnitInput value={percent} onChange={setPercent} unit="%" label="Процент" width="w-24" autoFocus />
            <select
              className={cn(selectClassName, "h-9 w-auto min-w-0 max-w-full sm:min-w-64")}
              value={percentBase === "all" ? "all" : `point:${pointId}`}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "all") setPercentBase("all");
                else {
                  setPercentBase("point");
                  setPointId(value.slice(6));
                }
              }}
              aria-label="От чьей выручки"
            >
              {form.points.map((point) => (
                <option key={point.id} value={`point:${point.id}`}>
                  точки «{point.name}», в дни выходов
                </option>
              ))}
              <option value="all">всех точек за месяц</option>
            </select>
            <label className="flex w-full items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">статья выручки</span>
              <select className={cn(selectClassName, "h-8 w-auto min-w-0 text-xs")} value={categoryId} onChange={(event) => setCategoryId(event.target.value)} aria-label="Статья выручки">
                {form.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="w-full text-xs text-muted-foreground">«Всех точек за месяц» — например, для менеджера.</p>
          </Part>
          <Part
            on={useSales}
            onToggle={() => setUseSales(!useSales)}
            title="Процент от своих продаж"
            hint="чеки в кассе под входом сотрудника и онлайн-заказы, где он менеджер; возвраты по ним вычитаются"
          >
            <UnitInput value={salesPercent} onChange={setSalesPercent} unit="%" label="Процент от своих продаж" width="w-24" autoFocus />
            <div className="grid w-full gap-2 sm:grid-cols-2" role="radiogroup" aria-label="От чего процент">
              {(
                [
                  ["amount", "от суммы продаж", "сумма чеков и заказов после скидок, без доставки"],
                  ["margin", "от наценки", "продажа минус закупочная цена; проданное без закупочной цены не входит"],
                ] as const
              ).map(([value, label, note]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={salesBase === value}
                  onClick={() => setSalesBase(value)}
                  className={cn(
                    "flex gap-2.5 rounded-lg border bg-white p-2.5 text-left",
                    salesBase === value ? "border-primary ring-1 ring-primary/30" : "border-border hover:border-slate-300",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                      salesBase === value ? "border-primary" : "border-slate-300",
                    )}
                  >
                    {salesBase === value ? <span className="size-2 rounded-full bg-primary" /> : null}
                  </span>
                  <span>
                    <b className="block text-[13px] font-semibold">{label}</b>
                    <span className="block text-xs text-muted-foreground">{note}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className="w-full text-xs text-muted-foreground">
              Продажа считается в месяце, когда товар отдали покупателю. Возврат уменьшает процент в месяце возврата.
            </p>
            {!form.hasLogin ? (
              <p className="w-full rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
                У сотрудника нет входа в систему — продажи под ним не пробить, процент будет 0. Пригласите его в «Сотрудниках».
              </p>
            ) : null}
          </Part>
          <Part
            on={usePieces}
            onToggle={() => setUsePieces(!usePieces)}
            title="Сдельно"
            hint="за штуку или работу: «разгрузка машины — 400», количество вносят в расчёт месяца"
          >
            <div className="w-full space-y-2">
              {pieces.map((piece, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  {/* On a phone the name takes the whole row, the rate goes under it. */}
                  <Input
                    value={piece.name}
                    maxLength={80}
                    placeholder="Например: разгрузка машины"
                    aria-label="За что"
                    className="h-9 basis-full sm:flex-1 sm:basis-0"
                    onChange={(event) => setPieces(pieces.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))}
                  />
                  <UnitInput
                    value={piece.rate}
                    onChange={(value) => setPieces(pieces.map((item, i) => (i === index ? { ...item, rate: value } : item)))}
                    unit={unit}
                    label="Ставка"
                    width="min-w-0 flex-1 sm:w-32 sm:flex-none"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Убрать"
                    disabled={pieces.length === 1}
                    onClick={() => setPieces(pieces.filter((_, i) => i !== index))}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={() => setPieces([...pieces, { name: "", rate: "" }])}>
                <Plus />
                Ещё работа
              </Button>
            </div>
          </Part>
          <div className="grid gap-3 pt-2 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">Обычный аванс</span>
              <UnitInput value={advance} onChange={setAdvance} unit={unit} label="Обычный аванс" width="w-full" />
              <span className="block text-xs text-muted-foreground">подставляется в «Аванс за месяц»</span>
            </label>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">Действует с</span>
              <select className={cn(selectClassName, "h-9")} value={validFrom} onChange={(event) => setValidFrom(event.target.value)} aria-label="Действует с">
                {form.months.map((month) => (
                  <option key={month} value={month}>
                    с 01.{month.slice(5)}.{month.slice(0, 4)} — {monthLower(month)}
                  </option>
                ))}
              </select>
              <span className="block text-xs text-muted-foreground">
                {form.lastClosed
                  ? `${monthName(form.lastClosed)} закрыт — раньше ${monthLower(earliest)} схему не поменять`
                  : validFrom !== earliest
                    ? `${monthName(previousMonth(validFrom))} не закрыт — можно и ${monthSince(earliest)}`
                    : "закрытые месяцы не пересчитываются"}
              </span>
            </label>
          </div>
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {existingFrom ? (
              <button type="button" onClick={remove} disabled={busy} className="inline-flex items-center gap-1 text-red-600 hover:underline">
                <Trash2 className="size-3.5" />
                Удалить схему {monthSince(existingFrom)}
              </button>
            ) : example > 0 ? (
              `Пример за месяц${exampleParts.length ? `: ${exampleParts.join(" и ")}` : ""} = ${money(example)} ${unit}`
            ) : null}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Сохранить
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_LABELS = { open: "считаем", current: "идёт" } as const;

/** The «Зарплата» tab of the employee card. */
export function SalaryTab({ employeeId, data }: { employeeId: string; data: SalaryTabData }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const scheme = data.scheme;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
      <div className="rounded-xl border bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center">
          <h3 className="text-[15px] font-semibold">Как платим</h3>
          {data.canManage ? (
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => setEditing(true)}>
              <Pencil />
              {scheme ? "Изменить" : "Задать"}
            </Button>
          ) : null}
        </div>
        {notice ? <p className="mb-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p> : null}
        {scheme ? (
          <>
            <div className="space-y-2">
              {schemeLines(scheme, data.unit).map((line) => (
                <div key={`${line.label}-${line.value}`} className={cn("rounded-xl border px-3 py-2.5", line.label === "Обычный аванс" ? "" : "border-blue-200 bg-blue-50/40")}>
                  <b className="text-sm font-semibold">
                    {line.label} — {line.value}
                  </b>
                  {line.note ? <small className="block text-xs text-muted-foreground">{line.note}</small> : null}
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Действует с 01.{scheme.validFrom.slice(5)}.{scheme.validFrom.slice(0, 4)}.
              {data.previous ? ` Раньше: ${schemeShort(data.previous)} (до 01.${scheme.validFrom.slice(5)}.${scheme.validFrom.slice(0, 4)}).` : ""}
              {data.next ? ` ${capitalize(monthSince(data.next.validFrom))}: ${schemeShort(data.next)}.` : ""}
            </p>
          </>
        ) : data.next ? (
          <p className="text-sm text-muted-foreground">
            {capitalize(monthSince(data.next.validFrom))}: {schemeShort(data.next)}.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Схемы оплаты нет — сотрудник не попадает в «Зарплату». Задайте оклад, оплату за выход, процент от выручки или своих продаж, сдельную работу.
          </p>
        )}
      </div>
      <div className="rounded-xl border bg-white p-4 shadow-sm">
        <h3 className="mb-3 text-[15px] font-semibold">По месяцам</h3>
        {data.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Пока ничего не начисляли.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              {/* Four columns in 324 px on a phone: smaller headings, and the month's status drops under its name. */}
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground max-sm:text-[11px] max-sm:tracking-normal">
                <th className="py-2 font-medium">Месяц</th>
                <th className="py-2 pl-2 text-right font-medium">Начислено</th>
                <th className="py-2 pl-2 text-right font-medium">Выплачено</th>
                <th className="py-2 pl-2 text-right font-medium">Остаток</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((row) => (
                <tr key={row.month} className="border-b last:border-0">
                  <td className="py-2">
                    <Link href={`/dashboard/payroll/${employeeId}?month=${row.month}`} className="inline-flex flex-wrap items-center gap-x-1.5 hover:text-primary">
                      {monthName(row.month, data.today)}
                      {row.status === "closed" ? (
                        <Lock className="size-3 text-slate-400" aria-label="закрыт" />
                      ) : (
                        <small className="text-xs text-muted-foreground">{STATUS_LABELS[row.status]}</small>
                      )}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums">{money(row.accrued)}</td>
                  <td className="whitespace-nowrap py-2 pl-2 text-right tabular-nums">{money(row.paid)}</td>
                  <td className={cn("whitespace-nowrap py-2 pl-2 text-right font-semibold tabular-nums", Math.abs(row.rest) < 0.005 ? "text-slate-400" : row.rest > 0 ? "text-blue-700" : "text-amber-700")}>
                    {money(row.rest)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing ? (
        <SchemeDialog
          form={data.form}
          unit={data.unit}
          onClose={() => setEditing(false)}
          onSaved={(text) => {
            setEditing(false);
            setNotice(text);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
