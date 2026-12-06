"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Loader2, Printer } from "lucide-react";

import { Notice } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { DayMark, MonthTabs } from "@/components/payroll/payroll-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { setTimesheetDay } from "@/modules/payroll/payroll.actions";
import { DAY_LABELS, DAY_LETTERS, DAY_NEXT, monthLower, plural, type TimesheetData, type TimesheetRow } from "@/modules/payroll/types";

function totalNote(row: TimesheetRow) {
  const notes = [
    row.days.unpaid ? `Н: ${row.days.unpaid}` : null,
    row.days.sick ? `Б: ${row.days.sick}` : null,
    row.days.vacation ? `О: ${row.days.vacation}` : null,
  ].filter(Boolean);
  return notes.length ? notes.join(" · ") : plural(row.days.work, "выход", "выхода", "выходов");
}

/** «25 выходов · Н: 1»: the month's total under the name on a phone, where the total column is a long scroll away. */
function shortTotal(row: TimesheetRow) {
  const notes = [
    `${row.days.work} ${plural(row.days.work, "выход", "выхода", "выходов")}`,
    row.days.unpaid ? `Н: ${row.days.unpaid}` : null,
    row.days.sick ? `Б: ${row.days.sick}` : null,
    row.days.vacation ? `О: ${row.days.vacation}` : null,
  ].filter(Boolean);
  return notes.join(" · ");
}

export function TimesheetPage({ data }: { data: TimesheetData }) {
  const router = useRouter();
  const [rows, setRows] = useState(data.rows);
  const [saving, setSaving] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [exporting, startExport] = useTransition();
  const query = (month: string, point: string | null) => `/dashboard/timesheet?month=${month}${point ? `&point=${point}` : ""}`;

  // The page data changes on navigation: start from it again.
  const [source, setSource] = useState(data);
  if (source !== data) {
    setSource(data);
    setRows(data.rows);
  }

  function recount(row: TimesheetRow): TimesheetRow {
    const days = { ...row.days, work: 0, shiftWork: 0, off: 0, unpaid: 0, sick: 0, vacation: 0 };
    for (const cell of row.cells) {
      if (!cell.code) continue;
      days[cell.code] += 1;
      if (cell.code === "work" && cell.fromShift) days.shiftWork += 1;
    }
    return { ...row, days };
  }

  async function click(employeeId: string, date: string) {
    const row = rows.find((item) => item.employeeId === employeeId);
    const cell = row?.cells.find((item) => item.date === date);
    if (!row || !cell?.code || !data.canEdit || saving) return;
    const next = DAY_NEXT[cell.code];
    const key = `${employeeId}|${date}`;
    const before = rows;
    setSaving(key);
    setRows((current) =>
      current.map((item) =>
        item.employeeId === employeeId
          ? recount({ ...item, cells: item.cells.map((c) => (c.date === date ? { ...c, code: next, manual: true } : c)) })
          : item,
      ),
    );
    const result = await setTimesheetDay({ employeeId, date, code: next });
    setSaving(null);
    if (!result.ok) {
      setRows(before);
      setNotice({ tone: "error", text: result.error });
    }
  }

  function download() {
    startExport(async () => {
      // The Excel writer is heavy: load it only when someone asks for the file.
      const { downloadBlob, writeWorkbook } = await import("@/components/import/import-files");
      const header = ["Сотрудник", "Должность", "Точка", ...data.days.map((day) => `${day.day} ${day.weekday}`), "Выходов", "Н", "Б", "О"];
      const body = rows.map((row) => [
        row.fullName,
        row.position ?? "",
        row.pointName ?? "",
        ...row.cells.map((cell) => (cell.code === null ? "" : cell.code === "off" ? "" : DAY_LETTERS[cell.code])),
        row.days.work,
        row.days.unpaid || "",
        row.days.sick || "",
        row.days.vacation || "",
      ]);
      downloadBlob(
        await writeWorkbook([{ name: "Табель", rows: [header, ...body], widths: [26, 16, 18, ...data.days.map(() => 5), 9, 5, 5, 5] }]),
        `tabel-${data.month}.xlsx`,
      );
    });
  }

  const name = monthLower(data.month, data.today);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Табель"
        description="Кто открыл кассовую смену — тому выход ставится сам. Остальным отмечают вручную."
        hint={<p>Для оплаты «за выход» считаются выходы. Оклад уменьшают только дни «Н» (без оплаты). Закрытый месяц не меняется.</p>}
        action={
          <>
            <Button variant="outline" onClick={download} disabled={exporting || rows.length === 0}>
              {exporting ? <Loader2 className="animate-spin" /> : <Download />}
              Excel
            </Button>
            <Button variant="outline" asChild>
              <Link href={`/print/timesheet?month=${data.month}${data.point ? `&point=${data.point}` : ""}`} target="_blank">
                <Printer />
                Печать
              </Link>
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <MonthTabs tabs={data.tabs.map((tab) => ({ ...tab }))} month={data.month} today={data.today} onOpen={(month) => router.push(query(month, data.point))} />
        <select
          className={cn(selectClassName, "h-9 sm:w-56")}
          value={data.point ?? ""}
          onChange={(event) => router.push(query(data.month, event.target.value || null))}
          aria-label="Точка"
        >
          <option value="">Все точки</option>
          {data.points.map((point) => (
            <option key={point.id} value={point.id}>
              {point.name}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {data.status === "closed"
            ? `${name} закрыт — табель не меняется`
            : data.canEdit
              ? "Клик по клетке: выходной → В → Н → Б → О"
              : "Только просмотр"}
        </span>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <p className="px-6 py-12 text-center text-sm text-muted-foreground">
            {data.point ? "На этой точке в этом месяце никто не работал." : "В этом месяце нет сотрудников."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="border-separate border-spacing-0 text-xs">
              <thead>
                <tr>
                  {/* On a phone the names take a third of the screen and the days are finger-sized: a week is in sight. */}
                  <th className="sticky left-0 z-20 w-[124px] min-w-[124px] max-w-[124px] border-t bg-slate-50 px-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground shadow-[1px_0_0_hsl(var(--border))] sm:w-[190px] sm:min-w-[190px] sm:max-w-[190px] sm:px-3">
                    Сотрудник
                  </th>
                  {data.days.map((day) => (
                    <th
                      key={day.date}
                      className={cn(
                        "h-10 w-8 min-w-8 border-t text-center text-[11px] font-semibold leading-tight text-slate-600 sm:w-[26px] sm:min-w-[26px]",
                        day.weekend && "bg-slate-50",
                      )}
                    >
                      {day.day}
                      <i className={cn("block text-[10px] font-medium not-italic", day.weekend ? "text-red-400" : "text-slate-400")}>{day.weekday}</i>
                    </th>
                  ))}
                  <th className="right-0 z-10 w-[76px] min-w-[76px] border-t bg-slate-50 px-2 text-center text-[11px] font-semibold text-slate-600 shadow-[-1px_0_0_hsl(var(--border))] sm:sticky">
                    Выходов
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.employeeId}>
                    <td className="sticky left-0 z-20 h-11 max-w-[124px] border-t bg-white px-2 py-1 shadow-[1px_0_0_hsl(var(--border))] sm:h-[38px] sm:max-w-[190px] sm:px-3 sm:py-0">
                      <b className="line-clamp-2 text-[13px] font-semibold leading-tight [overflow-wrap:anywhere] sm:block sm:truncate sm:leading-normal">{row.fullName}</b>
                      <small className="hidden truncate text-[11.5px] text-muted-foreground sm:block">
                        {[row.position, row.pointName].filter(Boolean).join(" · ") || (row.hasScheme ? "" : "нет схемы оплаты")}
                      </small>
                      <small className="block text-[11px] leading-tight text-muted-foreground sm:hidden">
                        {!row.position && !row.pointName && !row.hasScheme ? "нет схемы оплаты" : shortTotal(row)}
                      </small>
                    </td>
                    {row.cells.map((cell, index) => {
                      const weekend = data.days[index]?.weekend;
                      if (!cell.code) return <td key={cell.date} className={cn("border-t bg-slate-100/70", weekend && "bg-slate-100")} title="вне периода работы в компании" />;
                      const busy = saving === `${row.employeeId}|${cell.date}`;
                      const title = `${cell.date.split("-").reverse().join(".")}: ${DAY_LABELS[cell.code]}${cell.code === "work" && cell.fromShift ? " (кассовая смена)" : ""}${
                        cell.manual && cell.fromShift && cell.code !== "work" ? " — поставлено вручную, смена была" : ""
                      }`;
                      return (
                        <td key={cell.date} className={cn("border-t text-center", weekend && "bg-slate-50")}>
                          {data.canEdit ? (
                            <button
                              type="button"
                              onClick={() => void click(row.employeeId, cell.date)}
                              title={title}
                              aria-label={`${row.fullName}, ${title}`}
                              className="rounded-md p-[5px] hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:p-0.5"
                            >
                              <DayMark code={cell.code} fromShift={cell.fromShift} className={busy ? "opacity-50" : undefined} />
                            </button>
                          ) : (
                            <span title={title}>
                              <DayMark code={cell.code} fromShift={cell.fromShift} />
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="right-0 z-10 border-t bg-slate-50 px-2 text-center text-[12.5px] font-semibold tabular-nums shadow-[-1px_0_0_hsl(var(--border))] sm:sticky">
                      {row.days.work}
                      <small className="block text-[10.5px] font-medium text-muted-foreground">{totalNote(row)}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t bg-slate-50 px-4 py-2.5 text-[12.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <DayMark code="work" fromShift className="size-[18px] text-[10px]" />
            выход · с зелёной точкой — из кассовой смены
          </span>
          {(["off", "unpaid", "sick", "vacation"] as const).map((code) => (
            <span key={code} className="inline-flex items-center gap-1.5">
              <DayMark code={code} className="size-[18px] text-[10px]" />
              {DAY_LABELS[code]}
            </span>
          ))}
          <span className="ml-auto">Оклад уменьшают только дни «Н»</span>
        </div>
      </Card>
    </div>
  );
}
