import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PrintError, PrintHead, PrintMeta, PrintPage, PrintSignatures } from "@/components/stock/print-parts";
import { getSession } from "@/lib/auth/session";
import { APP_TIME_ZONE } from "@/lib/dates";
import { formatAmount } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { loadOrderPage } from "@/modules/orders/orders.actions";
import { DELIVERY_LABELS } from "@/modules/orders/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Накладная" };

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

/** "03.12.2026" in the shop's time (print-parts' helpers live on the client). */
function dateOf(iso: string) {
  return new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: APP_TIME_ZONE });
}

const sum = (value: number) => formatAmount(Math.round(value * 100) / 100);

// Outside the dashboard shell: the page prints only the invoice handed over with the goods.
export default async function OrderInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  const result = await loadOrderPage(id);
  if (!result.ok) return <PrintError text={result.error} back={{ href: "/dashboard/orders", label: "К заказам" }} />;

  const { order, company, unit } = result.data;
  const back = { href: `/dashboard/orders/${order.id}`, label: order.isSale ? `Чек ${order.number}` : `Заказ № ${order.number}` };
  if (order.status === "cancelled") return <PrintError text={`Заказ № ${order.number} отменён — накладная не нужна.`} back={back} />;

  const lineDiscounts = order.items.some((item) => item.discount > 0);
  const columns = lineDiscounts ? 7 : 6;
  const meta: Array<[string, React.ReactNode]> = [
    ["Продавец", company.name],
    ["Точка", order.pointName],
    ["Покупатель", order.customer.isRetail ? "Розничный покупатель" : order.customer.name],
    ["Телефон", order.customer.phone ? formatPhone(order.customer.phone) : "—"],
  ];
  if (order.delivery) {
    meta.push(["Доставка", order.courier ? `${DELIVERY_LABELS[order.delivery]} · ${order.courier}` : DELIVERY_LABELS[order.delivery]]);
    meta.push(["Адрес", order.deliveryAddress ?? "—"]);
  }

  const totals: Array<{ label: string; value: string; strong?: boolean }> = [{ label: "Товары", value: sum(order.itemsTotal) }];
  if (order.discount > 0) totals.push({ label: "Скидка", value: `−${sum(order.discount)}` });
  if (order.deliveryCost > 0) totals.push({ label: "Доставка", value: sum(order.deliveryCost) });
  totals.push({ label: "Итого", value: sum(order.total), strong: true });
  if (order.returned > 0) totals.push({ label: "Возвращено товара", value: `−${sum(order.returned)}` });
  totals.push({ label: "Оплачено", value: sum(order.paid) });
  totals.push({ label: "К оплате", value: sum(Math.max(order.due, 0)), strong: true });

  return (
    <PrintPage back={back}>
      <PrintHead
        title={`Накладная № ${order.number}`}
        subtitle={`от ${dateOf(order.times.created)}`}
        right={
          <>
            <b className="text-black">{company.name}</b>
            <br />
            {order.pointName}
            {company.phone ? (
              <>
                <br />
                тел. {formatPhone(company.phone)}
              </>
            ) : null}
          </>
        }
      />
      <PrintMeta items={meta} />
      <table>
        <thead>
          <tr>
            <th style={{ width: 28 }}>№</th>
            <th>Товар</th>
            <th style={{ width: 104 }}>Артикул</th>
            <th className="num" style={{ width: 56 }}>
              Кол-во
            </th>
            <th className="num" style={{ width: 76 }}>
              Цена
            </th>
            {lineDiscounts ? (
              <th className="num" style={{ width: 70 }}>
                Скидка
              </th>
            ) : null}
            <th className="num" style={{ width: 84 }}>
              Сумма
            </th>
          </tr>
        </thead>
        <tbody>
          {order.items.length === 0 ? (
            <tr>
              <td colSpan={columns} className="py-4 text-center text-slate-500">
                В заказе нет товаров.
              </td>
            </tr>
          ) : null}
          {order.items.map((item, index) => (
            <tr key={item.id}>
              <td className="text-slate-500">{index + 1}</td>
              <td>
                {item.name}
                {item.variantLabel ? ` · ${item.variantLabel}` : ""}
              </td>
              <td className="mono">{item.sku ?? ""}</td>
              <td className="num">{quantityFormat.format(item.quantity)}</td>
              <td className="num">{sum(item.price)}</td>
              {lineDiscounts ? <td className="num">{item.discount > 0 ? `−${sum(item.discount)}` : ""}</td> : null}
              <td className="num">{sum(item.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className="ml-auto mt-3" style={{ width: 300 }}>
        <tbody>
          {totals.map((line) => (
            <tr key={line.label}>
              <td className={line.strong ? "font-bold" : undefined}>{line.label}</td>
              <td className={line.strong ? "num font-bold" : "num"}>
                {line.value} {unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <PrintSignatures left="Отпустил (ФИО, подпись)" right="Получил (ФИО, подпись)" />
    </PrintPage>
  );
}
