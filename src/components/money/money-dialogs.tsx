"use client";

import { useState, useTransition } from "react";
import { Loader2, Undo2, Wallet } from "lucide-react";

import { Field, PayCell, SumInput, money, operationChange, typedSum } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel } from "@/lib/money";
import { cancelOperation } from "@/modules/money/money.actions";
import { addOpeningBalance } from "@/modules/money/settings.actions";
import { operationNumber, type OperationRow, type PlaceOption, type PlaceRef } from "@/modules/money/types";

/** Cancels an operation by a reverse row. */
export function CancelOperationDialog({
  row,
  onClose,
  onDone,
}: {
  row: OperationRow;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const change = operationChange(row);
  const number = operationNumber(row.number);

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await cancelOperation(row.id, reason);
      if (!result.ok) return setError(result.error);
      onDone(`Операция № ${number} отменена строкой № ${operationNumber(result.data.number)}.`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Undo2 className="size-5 text-red-600" />
            Отменить операцию № {number}?
          </DialogTitle>
          <DialogDescription>Появится обратная строка, деньги вернутся. Сама операция останется в истории.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-slate-50 px-3 py-2.5">
            <PayCell row={row} />
            <b className={`tabular-nums ${change.tone}`}>{change.text}</b>
          </div>
          <Field label="Причина">
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Например: ошиблись суммой"
              autoFocus
              aria-label="Причина"
            />
          </Field>
          {error ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Назад
          </Button>
          <Button onClick={submit} disabled={busy} className="bg-red-600 hover:bg-red-700">
            {busy ? <Loader2 className="animate-spin" /> : null}
            Отменить операцию
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Money that was in a place before the system started: «Начальный остаток» (not income in the report). */
export function OpeningDialog({
  places,
  today,
  currency,
  onClose,
  onDone,
}: {
  places: PlaceOption[];
  today: string;
  currency: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const unit = currencyLabel(currency);
  const [place, setPlace] = useState<string>(places[0]?.value ?? "");
  const [amount, setAmount] = useState("");
  const [opDate, setOpDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const option = places.find((item) => item.value === place);

  function submit() {
    setError(null);
    const sum = typedSum(amount);
    if (!(sum > 0)) return setError("Укажите сумму больше нуля.");
    startTransition(async () => {
      const result = await addOpeningBalance({ place: place as PlaceRef, amount, opDate });
      if (!result.ok) return setError(result.error);
      onDone(`Начальный остаток ${money(sum)} ${unit} внесён: ${option?.label ?? ""}.`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Wallet className="size-5 text-primary" />
            Начальный остаток
          </DialogTitle>
          <DialogDescription>Сколько денег было в месте до начала учёта. В итоги месяца как приход не входит.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          <Field label="Где лежат деньги" hint={option ? `Сейчас там ${money(option.balance)} ${unit}` : null}>
            <select className={selectClassName} value={place} onChange={(event) => setPlace(event.target.value)} aria-label="Где лежат деньги">
              {places.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Сумма">
            <SumInput value={amount} onChange={setAmount} unit={unit} autoFocus label="Сумма" />
          </Field>
          <Field label="На дату">
            <Input type="date" value={opDate} max={today} onChange={(event) => setOpDate(event.target.value)} aria-label="На дату" />
          </Field>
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
          <Button onClick={submit} disabled={busy || !place}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Внести
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
