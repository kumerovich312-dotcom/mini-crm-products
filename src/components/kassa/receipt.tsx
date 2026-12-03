"use client";

// The receipt for the 80 mm printer (and its preview). Not a fiscal receipt: online cash registers are not
// done without a separate decision of the owner.

import { formatPhone } from "@/lib/phone";
import type { PosBootstrap } from "@/modules/pos/types";

import { dateTimeText, fmt, methodName, money2, qty } from "./logic";
import type { TillSale } from "./store";

function Row({ left, right, bold }: { left: React.ReactNode; right: React.ReactNode; bold?: boolean }) {
  return (
    <div className={bold ? "flex justify-between gap-2 font-bold" : "flex justify-between gap-2"}>
      <span>{left}</span>
      <span className="whitespace-nowrap">{right}</span>
    </div>
  );
}

export function Receipt({ record, data }: { record: TillSale; data: PosBootstrap }) {
  const { sale } = record;
  const paid = money2(sale.payments.reduce((sum, payment) => sum + payment.amount, 0));
  const debt = money2(record.total - paid);
  const cash = data.methods.find((method) => method.place === "cash");
  return (
    <div className="font-mono text-[11.5px] leading-[1.45] text-slate-900">
      <div className="text-center">
        <div className="text-[13px] font-bold uppercase">{data.company.name}</div>
        {data.register.pointAddress ? <div>{data.register.pointAddress}</div> : <div>{data.register.pointName}</div>}
        {data.register.pointPhone ? <div>тел. {formatPhone(data.register.pointPhone)}</div> : null}
      </div>
      <div className="my-2 border-t border-dashed border-slate-400" />
      <div className="text-center">
        <div className="font-bold">ТОВАРНЫЙ ЧЕК № {record.serverNumber ?? record.numberText}</div>
        <div>
          {dateTimeText(sale.soldAt)} · {data.register.name}
        </div>
        <div>продавец {sale.sellerName}</div>
      </div>
      <div className="my-2 border-t border-dashed border-slate-400" />
      {sale.items.map((item, index) => (
        <div key={`${item.variantId}-${index}`}>
          <div>
            {item.name}
            {item.label ? `, ${item.label}` : ""}
          </div>
          <Row
            left={`${qty(item.quantity)} × ${fmt(item.price)}${item.discount > 0 ? `, скидка ${fmt(item.discount)}` : ""}`}
            right={fmt(item.price * item.quantity - item.discount)}
          />
        </div>
      ))}
      <div className="my-2 border-t border-dashed border-slate-400" />
      {sale.discount > 0 ? <Row left="Скидка на чек" right={`−${fmt(sale.discount)}`} /> : null}
      <Row left="ИТОГО" right={fmt(record.total)} bold />
      {sale.payments.map((payment) => (
        <Row
          key={payment.methodId}
          left={methodName(data.methods, payment.methodId)}
          right={fmt(payment.methodId === cash?.id && sale.cashGiven !== null ? sale.cashGiven : payment.amount)}
        />
      ))}
      {record.change > 0 ? <Row left="Сдача" right={fmt(record.change)} /> : null}
      {debt > 0 ? <Row left="В долг" right={fmt(debt)} bold /> : null}
      {sale.customer.kind !== "retail" ? <div className="mt-1">Покупатель: {record.customerName}</div> : null}
      <div className="my-2 border-t border-dashed border-slate-400" />
      <div className="text-center">
        <div>Сохраняйте чек для обмена и возврата</div>
        <div>Спасибо за покупку!</div>
      </div>
    </div>
  );
}

/** What goes to the printer: only this block is printed (see the print styles of /kassa). */
export function PrintArea({ record, data }: { record: TillSale; data: PosBootstrap }) {
  return (
    <div id="kassa-print" aria-hidden className="hidden">
      <Receipt record={record} data={data} />
    </div>
  );
}
