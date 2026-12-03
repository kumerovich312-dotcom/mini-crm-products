"use client";

import { MessageCircle } from "lucide-react";

import { DayMark, dayDot, money, signedMoney } from "@/components/payroll/payroll-parts";
import { PrintHead, PrintPage, PrintSignatures, printDateTime } from "@/components/stock/print-parts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PAYMENT_LABELS, monthLower, monthName, type PayslipData, type TimesheetData } from "@/modules/payroll/types";

/** The payslip as plain text: for WhatsApp. */
function slipText(data: PayslipData): string {
  const { row, unit } = data;
  const lines = [
    `Расчётный листок — ${monthLower(data.month)}`,
    data.employee.fullName,
    "",
    "Начислено:",
    ...row.lines.map((line) => `• ${line.title}: ${["bonus", "fine", "piece", "correction"].includes(line.kind) ? signedMoney(line.amount) : money(line.amount)}`),
    `Итого начислено: ${money(row.accrued)} ${unit}`,
  ];
  if (Math.abs(row.carry) >= 0.005) lines.push(`${row.carry > 0 ? "Долг прошлых месяцев" : "Переплата прошлых месяцев"}: ${signedMoney(row.carry)}`);
  const paid = row.payments.filter((payment) => !payment.cancelled);
  if (paid.length) {
    lines.push("", "Выплачено:");
    for (const payment of paid) lines.push(`• ${PAYMENT_LABELS[payment.kind]} ${dayDot(payment.opDate)}: ${money(payment.amount)}`);
  }
  lines.push("", `${row.due < 0 ? "Переплата" : "К выплате"}: ${money(Math.abs(row.due))} ${unit}`);
  if (data.tabelNote) lines.push(data.tabelNote);
  lines.push("", data.companyName);
  return lines.join("\n");
}

export function Payslip({ data, printedAt }: { data: PayslipData; printedAt: string }) {
  const { row, unit } = data;
  const phone = data.employee.phone?.replace(/\D/g, "") ?? "";
  const whatsapp = `https://wa.me/${phone}?text=${encodeURIComponent(slipText(data))}`;
  const paid = row.payments.filter((payment) => !payment.cancelled);
  return (
    <PrintPage
      back={{ href: `/dashboard/payroll/${data.employee.id}?month=${data.month}`, label: "К расчёту" }}
      actions={
        <Button variant="outline" asChild>
          <a href={whatsapp} target="_blank" rel="noreferrer" title={phone ? `Откроется WhatsApp с текстом листка для ${data.employee.phone}` : "У сотрудника нет телефона: выберите чат в WhatsApp сами"}>
            <MessageCircle />
            Отправить в WhatsApp
          </a>
        </Button>
      }
    >
      <PrintHead
        title="Расчётный листок"
        subtitle={`${monthName(data.month)} · ${data.companyName}${data.status !== "closed" ? " · месяц не закрыт" : ""}`}
        right={
          <>
            <b className="text-[13px] text-black">{data.employee.fullName}</b>
            <br />
            {[data.employee.position, data.employee.pointName].filter(Boolean).join(" · ")}
            <br />
            Напечатано {printDateTime(printedAt)}
          </>
        }
      />
      <table className="mt-5">
        <thead>
          <tr>
            <th>Начислено</th>
            <th className="num w-32">Сумма, {unit}</th>
          </tr>
        </thead>
        <tbody>
          {row.lines.length === 0 ? (
            <tr>
              <td colSpan={2}>Ничего не начислено</td>
            </tr>
          ) : null}
          {row.lines.map((line) => (
            <tr key={line.key}>
              <td>
                {line.title}
                {line.detail ? <div className="text-[11px] text-slate-600">{line.detail}</div> : null}
              </td>
              <td className="num">{["bonus", "fine", "piece", "correction"].includes(line.kind) ? signedMoney(line.amount) : money(line.amount)}</td>
            </tr>
          ))}
          <tr>
            <td>
              <b>Итого начислено</b>
            </td>
            <td className="num">
              <b>{money(row.accrued)}</b>
            </td>
          </tr>
          {Math.abs(row.carry) >= 0.005 ? (
            <tr>
              <td>{row.carry > 0 ? "Долг прошлых месяцев" : "Переплата прошлых месяцев"}</td>
              <td className="num">{signedMoney(row.carry)}</td>
            </tr>
          ) : null}
          {paid.map((payment) => (
            <tr key={payment.id}>
              <td>
                {PAYMENT_LABELS[payment.kind]} {dayDot(payment.opDate)}
              </td>
              <td className="num">−{money(payment.amount)}</td>
            </tr>
          ))}
          <tr>
            <td>
              <b>{row.due < 0 ? "Переплата" : row.due === 0 ? "Остаток" : "К выплате"}</b>
            </td>
            <td className="num">
              <b>{money(Math.abs(row.due))}</b>
            </td>
          </tr>
        </tbody>
      </table>
      {data.tabelNote ? <p className="mt-3 text-[12px] text-slate-600">{data.tabelNote}.</p> : null}
      <PrintSignatures left="Выдал(а)" right="Получил(а)" />
    </PrintPage>
  );
}

/** The timesheet on paper: A4 on its side. */
export function TimesheetPrint({ data, companyName, printedAt }: { data: TimesheetData; companyName: string; printedAt: string }) {
  const point = data.points.find((item) => item.id === data.point)?.name ?? null;
  return (
    <PrintPage landscape back={{ href: `/dashboard/timesheet?month=${data.month}${data.point ? `&point=${data.point}` : ""}`, label: "К табелю" }}>
      <PrintHead
        title="Табель учёта рабочего времени"
        subtitle={`${monthName(data.month)} · ${point ? `точка «${point}»` : "все точки"}`}
        right={
          <>
            {companyName}
            <br />
            Напечатано {printDateTime(printedAt)}
          </>
        }
      />
      <table className="mt-4" style={{ tableLayout: "fixed" }}>
        <thead>
          <tr>
            <th style={{ width: "42mm" }}>Сотрудник</th>
            {data.days.map((day) => (
              <th key={day.date} className={cn("text-center", day.weekend && "!bg-slate-200")} style={{ padding: "3px 0", fontSize: 9, textAlign: "center" }}>
                {day.day}
                <div style={{ fontSize: 8, fontWeight: 400 }}>{day.weekday}</div>
              </th>
            ))}
            <th className="text-center" style={{ width: "17mm", fontSize: 8.5, textAlign: "center", padding: "3px 2px" }}>
              Выходов
            </th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.employeeId}>
              <td style={{ fontSize: 11 }}>
                <b>{row.fullName}</b>
                {row.position ? <div style={{ fontSize: 9.5, color: "#555" }}>{row.position}</div> : null}
              </td>
              {row.cells.map((cell) => (
                <td key={cell.date} className="text-center" style={{ padding: "3px 0", textAlign: "center", verticalAlign: "middle", background: cell.code === null ? "#eee" : undefined }}>
                  {cell.code && cell.code !== "off" ? <DayMark code={cell.code} className="!size-[16px] !text-[9px]" /> : ""}
                </td>
              ))}
              <td className="num text-center" style={{ fontSize: 11, textAlign: "center", verticalAlign: "middle" }}>
                <b>{row.days.work}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[10.5px] text-slate-600">В — выход, Н — без оплаты, Б — больничный, О — отпуск; пусто — выходной; серым — вне периода работы.</p>
      <PrintSignatures left="Табель составил(а)" right="Проверил(а)" />
    </PrintPage>
  );
}
