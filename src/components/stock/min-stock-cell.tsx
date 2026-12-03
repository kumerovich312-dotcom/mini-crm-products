"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { setStockMinimum } from "@/modules/stock/stock.actions";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

/**
 * Colour of a stock number: red — nothing left, amber — «мало». With a minimum — at it or below;
 * without minimums on the product — 1–3 pieces, as before.
 */
export function stockTone(quantity: number, min: number | null, productHasMinimums: boolean): string | undefined {
  if (quantity <= 0) return "text-red-600";
  if (min !== null) return min > 0 && quantity <= min ? "text-amber-700" : undefined;
  if (!productHasMinimums && quantity <= 3) return "text-amber-700";
  return undefined;
}

/** «Мин.» of one variant: a number that turns into a field on click (with the right). */
export function MinStockCell({
  variantId,
  value,
  canEdit,
  label,
  onSaved,
}: {
  variantId: string;
  value: number | null;
  canEdit: boolean;
  /** "Кроссовки · 38" — for the field's name. */
  label: string;
  onSaved: (min: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = value === null ? "—" : quantityFormat.format(value);

  if (!canEdit) {
    return <span className={cn("tabular-nums", value === null && "text-slate-300")}>{shown}</span>;
  }

  function start() {
    setText(value === null ? "" : String(value));
    setError(null);
    setEditing(true);
  }

  async function save() {
    if (saving) return;
    const next = text.trim().replace(",", ".");
    if (next === (value === null ? "" : String(value))) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const result = await setStockMinimum({ variantId, quantity: next === "" ? null : next });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setEditing(false);
    onSaved(result.data.min);
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={start}
        className={cn(
          "min-w-10 rounded px-1.5 py-0.5 text-right tabular-nums hover:bg-primary/5 hover:text-primary hover:ring-1 hover:ring-primary/30",
          value === null && "text-slate-300",
        )}
        title="Минимальный остаток: на нём и ниже — «мало». Нажмите, чтобы изменить."
        aria-label={`Минимальный остаток: ${label}`}
      >
        {shown}
      </button>
    );
  }

  return (
    <span className="relative inline-flex items-center justify-end gap-1">
      {saving ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
      <Input
        autoFocus
        inputMode="decimal"
        value={text}
        placeholder="нет"
        disabled={saving}
        aria-label={`Минимальный остаток: ${label}`}
        aria-invalid={error ? true : undefined}
        className={cn("h-7 w-20 px-2 text-right", error && "border-red-300 focus-visible:ring-red-300")}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onFocus={(event) => event.target.select()}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
      />
      {error ? (
        <span className="absolute right-0 top-full z-20 mt-1 w-60 rounded-md border border-red-100 bg-red-50 px-2 py-1 text-left text-xs font-normal text-red-700 shadow-sm">
          {error}
        </span>
      ) : null}
    </span>
  );
}
