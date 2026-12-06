"use client";

import { useEffect, useRef, useState } from "react";
import { Delete } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { parseSum } from "./logic";

// «Сколько взять за услугу?» — a service whose price the cashier types at each sale (repair, delivery by
// distance). The pad is for a touch till; a keyboard types straight into the field.

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "00"] as const;
const MAX_DIGITS = 9;

export function PriceDialog({
  name,
  start,
  unit,
  onClose,
  onDone,
}: {
  name: string;
  /** The sum to start from: the price of the card or the price of the line being changed; 0 — empty. */
  start: number;
  unit: string;
  onClose: () => void;
  onDone: (price: number) => void;
}) {
  const [text, setText] = useState(start > 0 ? String(start).replace(".", ",") : "");
  // The start sum behaves like selected text: the first key of the pad replaces it.
  const [fresh, setFresh] = useState(start > 0);
  const inputRef = useRef<HTMLInputElement>(null);
  // A touch screen would cover the pad with its own keyboard.
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.select(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const value = parseSum(text);
  const valid = Number.isFinite(value) && value >= 0 && value < 1e9;

  const press = (key: (typeof KEYS)[number]) => {
    const base = fresh ? "" : text;
    setFresh(false);
    if (key === "back") return setText(base.slice(0, -1));
    if (base.replace(/\D/g, "").length + key.length > MAX_DIGITS) return;
    // «00» on an empty field is still zero.
    setText(base === "" || base === "0" ? String(Number(key)) : base + key);
  };

  const done = () => {
    if (valid) onDone(value);
  };

  return (
    <Dialog open onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-[360px]">
        <form
          className="space-y-4 p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            done();
          }}
        >
          <div>
            <DialogTitle className="text-lg font-semibold [overflow-wrap:anywhere]">{name}</DialogTitle>
            <DialogDescription>Сколько взять за услугу?</DialogDescription>
          </div>
          <label className={cn("flex h-14 items-center gap-2 rounded-xl border-2 px-3.5 focus-within:border-primary", !valid && text ? "border-red-300" : "border-slate-200")}>
            <input
              ref={inputRef}
              aria-label="Сумма за услугу"
              inputMode={touch ? "none" : "decimal"}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-2xl font-bold tabular-nums outline-none"
              value={text}
              placeholder="0"
              onChange={(event) => {
                setFresh(false);
                setText(event.target.value);
              }}
            />
            <span className="text-sm text-muted-foreground">{unit}</span>
          </label>
          <div className="grid grid-cols-3 gap-2">
            {KEYS.map((key) => (
              <button
                key={key}
                type="button"
                aria-label={key === "back" ? "Стереть" : key}
                onClick={() => press(key)}
                className="flex h-12 items-center justify-center rounded-xl border bg-white text-lg font-semibold tabular-nums hover:bg-slate-50 active:bg-slate-100"
              >
                {key === "back" ? <Delete className="size-5" /> : key}
              </button>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Отмена
            </Button>
            <Button type="submit" disabled={!valid || text === ""}>
              В чек
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
