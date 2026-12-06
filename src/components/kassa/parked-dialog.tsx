"use client";

import { Pause, Play, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

import { cartTotals, fmt, qty, timeText } from "./logic";
import type { ParkedCart } from "./store";

/** Carts put aside («покупатель пошёл за картой»): back to the sale in one click. */
export function ParkedDialog({
  open,
  parked,
  unit,
  onClose,
  onRestore,
  onDelete,
}: {
  open: boolean;
  parked: ParkedCart[];
  unit: string;
  onClose: () => void;
  onRestore: (cart: ParkedCart) => Promise<void>;
  onDelete: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-[560px]">
        <div className="space-y-4 p-4 sm:p-6">
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <Pause className="size-5" />
            </span>
            <div>
              <DialogTitle className="text-lg font-semibold">Отложенные чеки</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">Хранятся на этом компьютере. Текущий чек при возврате отложится сам.</DialogDescription>
            </div>
          </div>
          {parked.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">Отложенных чеков нет.</p>
          ) : (
            <div className="divide-y rounded-xl border">
              {parked.map((cart) => {
                const totals = cartTotals(cart.lines, cart.receiptDiscount);
                return (
                  <div key={cart.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <b className="block truncate">
                        {cart.customer.kind === "retail" ? "Розничный покупатель" : cart.customer.name} · {fmt(totals.total)} {unit}
                      </b>
                      <small className="block truncate text-xs text-muted-foreground">
                        {timeText(cart.parkedAt)} · {cart.sellerName} · {qty(totals.pieces)} шт: {cart.lines.map((line) => line.name).join(", ")}
                      </small>
                    </div>
                    <Button size="sm" onClick={() => void onRestore(cart)}>
                      <Play />
                      Вернуть
                    </Button>
                    <button
                      type="button"
                      aria-label="Удалить"
                      className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600"
                      onClick={() => {
                        if (window.confirm("Удалить отложенный чек?")) onDelete(cart.id);
                      }}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
