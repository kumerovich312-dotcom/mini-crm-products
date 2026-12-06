import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PrintError, PrintHead, PrintMeta, PrintPage, PrintSignatures } from "@/components/stock/print-parts";
import { getSession } from "@/lib/auth/session";
import { APP_TIME_ZONE } from "@/lib/dates";
import { formatAmount } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { loadOrderPage } from "@/modules/orders/orders.actions";
import { CHANNEL_LABELS, DELIVERY_LABELS, PAY_TERM_LABELS } from "@/modules/orders/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Сборочный лист" };

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

/** "03.12.2026, 10:05" in the shop's time (print-parts' helpers live on the client). */
function dateTime(iso: string) {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: APP_TIME_ZONE,
  });
}

const sum = (value: number) => formatAmount(Math.round(value * 100) / 100);

// Outside the dashboard shell: the page prints only the sheet. The picker ticks «Собрано» line by line.
export default async function OrderPickSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  const result = await loadOrderPage(id);
  if (!result.ok) return <PrintError text={result.error} back={{ href: "/dashboard/orders", label: "К заказам" }} />;

  const { order, company, unit } = result.data;
  const back = { href: `/dashboard/orders/${order.id}`, label: `Заказ № ${order.number}` };
  if (order.isSale) {
    return <PrintError text="Сборочный лист печатают только для онлайн-заказов: продажа в магазине уже выдана покупателю." back={back} />;
  }
  if (order.status === "cancelled") return <PrintError text={`Заказ № ${order.number} отменён — собирать нечего.`} back={back} />;

  // Services are not on a shelf: they are named under the table, not picked.
  const goods = order.items.filter((item) => !item.isService);
  const services = order.items.filter((item) => item.isService);
  const pieces = goods.reduce((total, item) => total + item.quantity, 0);
  const delivery = order.delivery ? DELIVERY_LABELS[order.delivery] : "—";
  const meta: Array<[string, React.ReactNode]> = [
    ["Точка", order.pointName],
    ["Менеджер", order.managerName ?? "—"],
    ["Клиент", order.customer.name],
    ["Телефон", order.customer.phone ? formatPhone(order.customer.phone) : "—"],
    ["Доставка", order.courier ? `${delivery} · ${order.courier}` : delivery],
    ["Когда", order.deliveryWhen ?? "—"],
  ];
  if (order.deliveryAddress) meta.push(["Адрес", order.deliveryAddress]);
  meta.push(["Оплата", order.due > 0 ? `к оплате ${sum(order.due)} ${unit} (${PAY_TERM_LABELS[order.payTerm]})` : "оплачено"]);

  return (
    <PrintPage back={back}>
      <PrintHead
        title="Сборочный лист"
        subtitle={`Заказ № ${order.number} от ${dateTime(order.times.created)} · ${CHANNEL_LABELS[order.channel]}`}
        right={
          <>
            {company.name}
            <br />
            Напечатан {dateTime(new Date().toISOString())}
          </>
        }
      />
      <PrintMeta items={meta} />
      {order.comment ? (
        <div className="mb-3.5 rounded border border-slate-300 px-3 py-2">
          <span className="text-slate-600">Комментарий:</span> <b className="whitespace-pre-line">{order.comment}</b>
        </div>
      ) : null}
      <table>
        <thead>
          <tr>
            <th style={{ width: 28 }}>№</th>
            <th>Товар</th>
            <th style={{ width: 130 }}>Вариант</th>
            <th style={{ width: 110 }}>Артикул</th>
            <th className="num" style={{ width: 60 }}>
              Кол-во
            </th>
            <th style={{ width: 64, textAlign: "center" }}>Собрано</th>
          </tr>
        </thead>
        <tbody>
          {goods.length === 0 ? (
            <tr>
              <td colSpan={6} className="py-4 text-center text-slate-500">
                В заказе нет товаров.
              </td>
            </tr>
          ) : null}
          {goods.map((item, index) => (
            <tr key={item.id}>
              <td className="text-slate-500">{index + 1}</td>
              <td>{item.name}</td>
              <td>{item.variantLabel ?? ""}</td>
              <td className="mono">{item.sku ?? ""}</td>
              <td className="num">
                <b>{quantityFormat.format(item.quantity)}</b>
              </td>
              <td style={{ textAlign: "center", height: 26 }}>
                <span className="inline-block size-4 border border-slate-500 align-middle" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-right text-[12px] text-slate-600">
        Всего: {goods.length} поз. · {quantityFormat.format(pieces)} шт.
      </p>
      {services.length > 0 ? (
        <p className="mt-1 text-[12px] text-slate-600">
          Услуги в заказе (собирать не нужно): {services.map((item) => `${item.name} × ${quantityFormat.format(item.quantity)}`).join(", ")}.
        </p>
      ) : null}
      <PrintSignatures left="Собрал (ФИО, подпись)" right="Проверил (ФИО, подпись)" />
    </PrintPage>
  );
}
