"use client";

import { useEffect, useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, Coins, Loader2 } from "lucide-react";

import { Field, PlaceDot, SumInput, money, timeOf, typedSum } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { currencyLabel } from "@/lib/money";
import { cn } from "@/lib/utils";
import { closeShift, loadShiftSummary, openShift } from "@/modules/money/money.actions";
import type { ShiftSummary } from "@/modules/money/types";

function Row({ label, value, tone, total }: { label: React.ReactNode; value: string; tone?: string; total?: boolean }) {
  return (
    <div className={cn("flex items-center justify-between gap-3 py-1.5", total && "mt-1 border-t pt-2.5 font-semibold")}>
      <span className={total ? undefined : "text-muted-foreground"}>{label}</span>
      <b className={cn("tabular-nums", tone)}>{value}</b>
    </div>
  );
}

const plural = (count: number) => (count % 10 === 1 && count % 100 !== 11 ? "операция" : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "операции" : "операций");

export function ShiftDialog({
  warehouseId,
  warehouseName,
  mode,
  currency,
  onClose,
  onDone,
}: {
  warehouseId: string;
  warehouseName: string;
  mode: "open" | "close";
  currency: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const unit = currencyLabel(currency);
  const [summary, setSummary] = useState<ShiftSummary | null>(null);
  const [counted, setCounted] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    let alive = true;
    loadShiftSummary(warehouseId).then((result) => {
      if (!alive) return;
      if (!result.ok) return setError(result.error);
      setSummary(result.data);
      setCounted(String(result.data.expected).replace(".", ","));
    });
    return () => {
      alive = false;
    };
  }, [warehouseId]);

  const value = typedSum(counted.trim() === "" ? "x" : counted);
  const difference = summary && Number.isFinite(value) ? Math.round((value - summary.expected) * 100) / 100 : 0;

  function submit() {
    setError(null);
    if (!Number.isFinite(value)) return setError("Укажите, сколько денег в кассе. Можно 0.");
    startTransition(async () => {
      const input = { warehouseId, counted, comment };
      const result = mode === "open" ? await openShift(input) : await closeShift(input);
      if (!result.ok) return setError(result.error);
      const diff =
        difference === 0 ? "" : difference > 0 ? `, излишек ${money(difference)} ${unit}` : `, недостача ${money(-difference)} ${unit}`;
      onDone(mode === "open" ? `Смена на кассе «${warehouseName}» открыта${diff}.` : `Смена на кассе «${warehouseName}» закрыта${diff}.`);
    });
  }

  const cashlessTotal = summary?.cashless.reduce((total, item) => total + item.amount, 0) ?? 0;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <span className="flex size-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
              <Coins className="size-4" />
            </span>
            {mode === "open" ? "Открыть смену" : "Закрыть смену"}
          </DialogTitle>
          <DialogDescription>
            Наличные · {warehouseName}
            {mode === "close" && summary?.openedAt ? ` · открыта в ${timeOf(summary.openedAt)}, ${summary.openedByName}` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          {!summary && !error ? (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Считаем кассу…
            </div>
          ) : null}
          {summary ? (
            <>
              {mode === "close" ? (
                <div className="rounded-lg border bg-slate-50 px-4 py-2">
                  <Row label="В кассе при открытии" value={money(summary.openingCounted)} />
                  <Row
                    label={`Приход наличными · ${summary.cashIn.count} ${plural(summary.cashIn.count)}`}
                    value={`+${money(summary.cashIn.amount)}`}
                    tone="text-emerald-700"
                  />
                  <Row
                    label={`Расход наличными · ${summary.cashOut.count} ${plural(summary.cashOut.count)}`}
                    value={`−${money(summary.cashOut.amount)}`}
                    tone="text-red-600"
                  />
                  {summary.transfersOut !== 0 ? <Row label="Перевели из кассы" value={`−${money(summary.transfersOut)}`} tone="text-red-600" /> : null}
                  {summary.transfersIn !== 0 ? <Row label="Перевели в кассу" value={`+${money(summary.transfersIn)}`} tone="text-emerald-700" /> : null}
                  <Row label="Должно быть в кассе" value={money(summary.expected)} total />
                </div>
              ) : (
                <div className="rounded-lg border bg-slate-50 px-4 py-2">
                  <Row label="По учёту в кассе" value={`${money(summary.expected)} ${unit}`} total />
                </div>
              )}
              {mode === "close" && summary.cashless.length > 0 ? (
                <div className="flex gap-2 rounded-lg border border-violet-100 bg-violet-50 px-3 py-2.5 text-violet-900">
                  <PlaceDot place="cashless" className="mt-1.5" />
                  <span>
                    Безналичными за смену <b>{money(cashlessTotal)}</b>:{" "}
                    {summary.cashless.map((item) => `${item.name} ${money(item.amount)}`).join(", ")} — их нет в кассе, в пересчёт не входят.
                  </span>
                </div>
              ) : null}
              <Field label={mode === "open" ? "Пересчитали — сколько в кассе сейчас" : "Пересчитали — фактически в кассе"}>
                <SumInput value={counted} onChange={setCounted} unit={unit} autoFocus label="Фактически в кассе" />
              </Field>
              {Number.isFinite(value) && difference !== 0 ? (
                <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-amber-900">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {difference < 0 ? "Недостача" : "Излишек"} <b>{money(Math.abs(difference))} {unit}</b>. Запишется{" "}
                    {difference < 0 ? "расходом «Недостача кассы»" : "приходом «Излишек кассы»"}, в кассе станет {money(value)}.
                  </span>
                </div>
              ) : Number.isFinite(value) ? (
                <div className="flex items-center gap-2 text-emerald-700">
                  <CheckCircle2 className="size-4" />
                  Сходится с учётом.
                </div>
              ) : null}
              {difference !== 0 ? (
                <Field label="Причина">
                  <Input
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    placeholder="Например: сдача покупателю, ошибка в расходе"
                    aria-label="Причина"
                  />
                </Field>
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
            Назад
          </Button>
          <Button onClick={submit} disabled={busy || !summary}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {mode === "open" ? "Открыть смену" : "Закрыть смену"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
