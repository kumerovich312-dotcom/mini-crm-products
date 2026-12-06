"use client";

import { CheckCircle2, Clock, MessageCircle, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { PosBootstrap } from "@/modules/pos/types";

import { fmt, methodName, money2, timeText } from "./logic";
import { Receipt } from "./receipt";
import type { TillSale } from "./store";

function Line({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-sm last:border-b-0">
      <span>{left}</span>
      <span className="text-right">{right}</span>
    </div>
  );
}

export function DoneDialog({
  record,
  data,
  onClose,
  onPrint,
  onWhatsapp,
}: {
  record: TillSale;
  data: PosBootstrap;
  onClose: () => void;
  onPrint: () => void;
  onWhatsapp: () => void;
}) {
  const { sale } = record;
  const unit = data.company.unit;
  const cash = data.methods.find((method) => method.place === "cash");
  const paid = money2(sale.payments.reduce((sum, payment) => sum + payment.amount, 0));
  const debt = money2(record.total - paid);
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-[900px] overflow-hidden p-0">
        <div className="grid md:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-4 p-7">
            <span className="flex size-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 className="size-7" />
            </span>
            <div>
              <DialogTitle className="text-xl font-semibold">Продажа {record.serverNumber ?? record.numberText} проведена</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                {fmt(record.total)} {unit} · {record.customerName}
              </DialogDescription>
            </div>
            <div className="rounded-xl border">
              {sale.payments.map((payment) =>
                payment.methodId === cash?.id && sale.cashGiven !== null ? (
                  <Line key={payment.methodId} left="Наличными получено" right={<b className="tabular-nums">{fmt(sale.cashGiven)}</b>} />
                ) : (
                  <Line key={payment.methodId} left={methodName(data.methods, payment.methodId)} right={<b className="tabular-nums">{fmt(payment.amount)}</b>} />
                ),
              )}
              {record.change > 0 ? <Line left="Сдача" right={<b className="tabular-nums text-emerald-700">{fmt(record.change)}</b>} /> : null}
              {debt > 0 ? <Line left="В долг" right={<b className="tabular-nums text-orange-700">{fmt(debt)}</b>} /> : null}
              <Line left="Товар" right={<span className="text-muted-foreground">списан с «{data.register.pointName}»</span>} />
              <Line left="Деньги" right={<span className="text-muted-foreground">{paid > 0 ? "в кассе точки" : "—"}</span>} />
              <Line
                left="В системе"
                right={
                  record.state === "sent" ? (
                    <span className="font-medium text-emerald-700">отправлено в {timeText(record.sentAt ?? sale.soldAt)} ✓</span>
                  ) : record.state === "error" ? (
                    <span className="font-medium text-red-600">не принят: {record.error}</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                      <Clock className="size-3.5" />
                      ждёт связи — уйдёт сам
                    </span>
                  )
                }
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={onPrint}>
                <Printer />
                Печать чека
              </Button>
              <Button variant="outline" onClick={onWhatsapp} disabled={!record.customerPhone} title={record.customerPhone ? undefined : "У покупателя нет телефона"}>
                <MessageCircle />В WhatsApp
              </Button>
              <span className="flex-1" />
              <Button autoFocus onClick={onClose}>
                Новая продажа
                <kbd className="rounded border border-white/40 px-1.5 text-[11px] font-semibold">Enter</kbd>
              </Button>
            </div>
          </div>
          <div className="hidden bg-slate-100 p-5 md:block">
            <div className="max-h-[70vh] overflow-y-auto rounded bg-white p-4 shadow-sm">
              <Receipt record={record} data={data} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
