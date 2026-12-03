// Payroll: reading the schemes, timesheet, lines and payouts, and calculating every month.
// No "use server": the payroll actions call these.
//
// A month is calculated from the employee's scheme in force that month, the timesheet (days set by hand
// over the cash shifts the employee opened), the revenue in the cash book, the employee's own sales
// and the lines added by hand.
// A closed month is not calculated again: its figures come from payroll_statements. What was paid is
// always live — a cancelled payout operation stops counting. What is left unpaid carries over.

import type { Pool, PoolClient } from "pg";

import { APP_TIME_ZONE } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { formatAmount } from "@/lib/money";
import { incomeByDay, operationStates, shiftDaysOf } from "@/modules/money/payouts";
import { staffSales, type StaffSalesRow } from "@/modules/orders/staff-sales";
import { listEmployees } from "@/modules/staff/queries";
import type { EmployeeRow } from "@/modules/staff/types";
import {
  daysInMonth,
  monthOf,
  nextMonth,
  plural,
  type CalcLine,
  type DayCode,
  type DaySummary,
  type EmployeeMonth,
  type MonthKey,
  type MonthStatus,
  type MonthTab,
  type PaymentRow,
  type Scheme,
  type SchemeChip,
  type TimesheetCell,
} from "@/modules/payroll/types";

type Runner = Pool | PoolClient;

const fmt = (value: number) => formatAmount(Math.round(value * 100) / 100);
const round2 = (value: number) => Math.round(value * 100) / 100;
/** "2026-11-12" → "12.11". */
const dayDot = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

type SchemeRow = {
  id: string;
  employee_id: string;
  valid_from: string;
  monthly: number | null;
  day_rate: number | null;
  percent: number | null;
  percent_base: "point" | "all" | null;
  percent_point_id: string | null;
  point_name: string | null;
  percent_category_id: string | null;
  category_name: string | null;
  sales_percent: number | null;
  sales_base: "amount" | "margin" | null;
  advance: number | null;
  pieces: Array<{ name: string; rate: number }>;
};

/** Every version of every scheme, by employee, oldest first. */
export async function listSchemes(runner: Runner, companyId: string, employeeId?: string): Promise<Map<string, Scheme[]>> {
  const result = await runner.query<SchemeRow>(
    `select s.id, s.employee_id, to_char(s.valid_from, 'YYYY-MM') as valid_from, s.monthly, s.day_rate, s.percent, s.percent_base,
            s.percent_point_id, w.name as point_name, s.percent_category_id, c.name as category_name, s.sales_percent, s.sales_base, s.advance,
            coalesce((select json_agg(json_build_object('name', p.name, 'rate', p.rate) order by p.sort_order, p.name)
                      from salary_scheme_pieces p where p.company_id = s.company_id and p.scheme_id = s.id), '[]'::json) as pieces
     from salary_schemes s
     left join warehouses w on w.company_id = s.company_id and w.id = s.percent_point_id
     left join money_categories c on c.company_id = s.company_id and c.id = s.percent_category_id
     where s.company_id = $1 and ($2::uuid is null or s.employee_id = $2)
     order by s.employee_id, s.valid_from`,
    [companyId, employeeId ?? null],
  );
  const map = new Map<string, Scheme[]>();
  for (const row of result.rows) {
    const list = map.get(row.employee_id) ?? [];
    list.push({
      id: row.id,
      validFrom: row.valid_from,
      monthly: row.monthly,
      dayRate: row.day_rate,
      percent: row.percent,
      percentBase: row.percent_base,
      percentPointId: row.percent_point_id,
      percentPointName: row.point_name,
      percentCategoryId: row.percent_category_id,
      percentCategoryName: row.category_name,
      salesPercent: row.sales_percent,
      salesBase: row.sales_base,
      advance: row.advance,
      pieces: row.pieces.map((piece) => ({ name: piece.name, rate: Number(piece.rate) })),
    });
    map.set(row.employee_id, list);
  }
  return map;
}

/** The version in force in the month: the last one that started by then. */
export function schemeAt(list: Scheme[] | undefined, month: MonthKey): Scheme | null {
  let found: Scheme | null = null;
  for (const scheme of list ?? []) if (scheme.validFrom <= month) found = scheme;
  return found;
}

export type ClosedMonth = { month: MonthKey; closedAt: string; closedByName: string; accrued: number; paid: number; debt: number };

export async function closedMonths(runner: Runner, companyId: string): Promise<Map<MonthKey, ClosedMonth>> {
  const result = await runner.query<{ month: string; closed_at: string; closed_by_name: string; accrued: number; paid: number; debt: number }>(
    `select to_char(month, 'YYYY-MM') as month, closed_at, closed_by_name, accrued, paid, debt
     from payroll_periods where company_id = $1 order by month`,
    [companyId],
  );
  return new Map(
    result.rows.map((row) => [
      row.month,
      { month: row.month, closedAt: row.closed_at, closedByName: row.closed_by_name, accrued: row.accrued, paid: row.paid, debt: row.debt },
    ]),
  );
}

/** What a closed month keeps for each employee. */
export type StatementDetails = Omit<EmployeeMonth, "paid" | "payments" | "carry" | "carryFrom" | "due">;

async function statementsOf(runner: Runner, companyId: string): Promise<Map<MonthKey, Map<string, StatementDetails>>> {
  const result = await runner.query<{ month: string; employee_id: string; details: StatementDetails }>(
    "select to_char(month, 'YYYY-MM') as month, employee_id, details from payroll_statements where company_id = $1",
    [companyId],
  );
  const map = new Map<MonthKey, Map<string, StatementDetails>>();
  for (const row of result.rows) {
    const month = map.get(row.month) ?? new Map<string, StatementDetails>();
    month.set(row.employee_id, row.details);
    map.set(row.month, month);
  }
  return map;
}

/** Days set by hand in the timesheet, by employee and date. */
export async function manualDays(runner: Runner, companyId: string, from: string, to: string): Promise<Map<string, Map<string, DayCode>>> {
  const result = await runner.query<{ employee_id: string; day: string; code: DayCode }>(
    "select employee_id, day, code from timesheet_days where company_id = $1 and day between $2 and $3",
    [companyId, from, to],
  );
  const map = new Map<string, Map<string, DayCode>>();
  for (const row of result.rows) {
    const days = map.get(row.employee_id) ?? new Map<string, DayCode>();
    days.set(row.day, row.code);
    map.set(row.employee_id, days);
  }
  return map;
}

type LineRow = {
  id: string;
  employee_id: string;
  month: string;
  kind: "bonus" | "fine" | "piece" | "correction";
  amount: number;
  piece_name: string | null;
  quantity: number | null;
  rate: number | null;
  shift_id: string | null;
  shift_day: string | null;
  shift_point: string | null;
  for_month: string | null;
  comment: string | null;
  created_by_name: string;
  created_at: string;
};

async function linesFrom(runner: Runner, companyId: string, fromMonth: MonthKey): Promise<LineRow[]> {
  const result = await runner.query<LineRow>(
    `select l.id, l.employee_id, to_char(l.month, 'YYYY-MM') as month, l.kind, l.amount, l.piece_name, l.quantity, l.rate,
            l.shift_id, to_char((s.opened_at at time zone $3)::date, 'YYYY-MM-DD') as shift_day, w.name as shift_point,
            to_char(l.for_month, 'YYYY-MM') as for_month, l.comment, l.created_by_name, l.created_at
     from payroll_lines l
     left join cash_shifts s on s.company_id = l.company_id and s.id = l.shift_id
     left join money_accounts a on a.company_id = s.company_id and a.id = s.account_id
     left join warehouses w on w.company_id = a.company_id and w.id = a.warehouse_id
     where l.company_id = $1 and l.month >= $2::date
     order by l.created_at`,
    [companyId, `${fromMonth}-01`, APP_TIME_ZONE],
  );
  return result.rows;
}

/** Deductions already made for shortages of these shifts: shift → month. */
export async function deductedShifts(runner: Runner, companyId: string, shiftIds: string[]): Promise<Map<string, MonthKey>> {
  if (shiftIds.length === 0) return new Map();
  const result = await runner.query<{ shift_id: string; month: string }>(
    "select shift_id, to_char(month, 'YYYY-MM') as month from payroll_lines where company_id = $1 and shift_id = any($2::uuid[])",
    [companyId, shiftIds],
  );
  return new Map(result.rows.map((row) => [row.shift_id, row.month]));
}

async function paymentsOf(runner: Runner, companyId: string): Promise<Array<PaymentRow & { employeeId: string }>> {
  const result = await runner.query<{ id: string; employee_id: string; month: string; kind: "advance" | "salary"; amount: number; operation_id: string }>(
    `select id, employee_id, to_char(month, 'YYYY-MM') as month, kind, amount, operation_id
     from payroll_payments where company_id = $1 order by created_at`,
    [companyId],
  );
  const states = await operationStates(
    runner,
    companyId,
    result.rows.map((row) => row.operation_id),
  );
  return result.rows.map((row) => {
    const state = states.get(row.operation_id);
    return {
      id: row.id,
      employeeId: row.employee_id,
      kind: row.kind,
      month: row.month,
      amount: row.amount,
      opDate: state?.opDate ?? "",
      operationNumber: state?.number ?? 0,
      where: state?.where ?? "",
      cancelled: state?.cancelled ?? false,
    };
  });
}

async function firstLineMonth(runner: Runner, companyId: string): Promise<MonthKey | null> {
  const result = await runner.query<{ month: string | null }>(
    "select to_char(min(month), 'YYYY-MM') as month from payroll_lines where company_id = $1",
    [companyId],
  );
  return result.rows[0]?.month ?? null;
}

// ---------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------

export type DayInputs = {
  manual: Map<string, Map<string, DayCode>>;
  /** user id → dates with a cash shift the user opened. */
  shifts: Map<string, Set<string>>;
};

export function monthDates(month: MonthKey): string[] {
  return Array.from({ length: daysInMonth(month) }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

export function isEmployedOn(employee: Pick<EmployeeRow, "hiredOn" | "firedOn">, date: string): boolean {
  return (!employee.hiredOn || date >= employee.hiredOn) && (!employee.firedOn || date <= employee.firedOn);
}

export function employedInMonth(employee: Pick<EmployeeRow, "hiredOn" | "firedOn">, month: MonthKey): boolean {
  const dates = monthDates(month);
  return (!employee.hiredOn || employee.hiredOn <= dates[dates.length - 1]) && (!employee.firedOn || employee.firedOn >= dates[0]);
}

/** The timesheet of one employee in one month. */
export function dayCells(employee: EmployeeRow, month: MonthKey, inputs: DayInputs): { cells: TimesheetCell[]; summary: DaySummary } {
  const dates = monthDates(month);
  const manual = inputs.manual.get(employee.id);
  const shifts = employee.userId ? inputs.shifts.get(employee.userId) : undefined;
  const summary: DaySummary = { days: dates.length, employed: 0, work: 0, shiftWork: 0, off: 0, unpaid: 0, sick: 0, vacation: 0 };
  const cells = dates.map((date): TimesheetCell => {
    if (!isEmployedOn(employee, date)) return { date, code: null, fromShift: false, manual: false };
    const fromShift = shifts?.has(date) ?? false;
    const set = manual?.get(date);
    const code: DayCode = set ?? (fromShift ? "work" : "off");
    summary.employed += 1;
    summary[code] += 1;
    if (code === "work" && fromShift) summary.shiftWork += 1;
    return { date, code, fromShift, manual: set !== undefined };
  });
  return { cells, summary };
}

// ---------------------------------------------------------------------------
// One employee, one month
// ---------------------------------------------------------------------------

const workWord = (count: number) => plural(count, "выход", "выхода", "выходов");
const dayWord = (count: number) => plural(count, "день", "дня", "дней");
/** «из 31 дня», «из 30 дней». */
const ofDays = (count: number) => (count % 10 === 1 && count % 100 !== 11 ? "дня" : "дней");

export function schemeChips(scheme: Scheme | null): SchemeChip[] {
  if (!scheme) return [];
  const chips: SchemeChip[] = [];
  if (scheme.monthly) chips.push({ tone: "monthly", text: `оклад ${fmt(scheme.monthly)}` });
  if (scheme.dayRate) chips.push({ tone: "day", text: `${fmt(scheme.dayRate)} за выход` });
  if (scheme.percent) chips.push({ tone: "percent", text: `${fmt(scheme.percent)}% выручки ${scheme.percentBase === "point" ? "точки" : "всех точек"}` });
  if (scheme.salesPercent) {
    chips.push({ tone: "sales", text: `${fmt(scheme.salesPercent)}% ${scheme.salesBase === "margin" ? "наценки своих продаж" : "своих продаж"}` });
  }
  if (scheme.pieces.length === 1) chips.push({ tone: "piece", text: `${scheme.pieces[0].name} — ${fmt(scheme.pieces[0].rate)}` });
  else if (scheme.pieces.length > 1) chips.push({ tone: "piece", text: `сдельно: ${scheme.pieces.length} ${plural(scheme.pieces.length, "работа", "работы", "работ")}` });
  return chips;
}

export type Revenue = Map<string, Map<string, Map<string, number>>>; // category → date → point ("" for none) → amount

function revenueOn(revenue: Revenue, categoryId: string, date: string, pointId: string | null): number {
  const byPoint = revenue.get(categoryId)?.get(date);
  if (!byPoint) return 0;
  if (pointId) return byPoint.get(pointId) ?? 0;
  let total = 0;
  for (const amount of byPoint.values()) total += amount;
  return total;
}

function manualLine(row: LineRow): CalcLine {
  const by = `${row.created_by_name}, ${dayDot(row.created_at.slice(0, 10))}`;
  if (row.kind === "piece") {
    return {
      key: row.id,
      kind: "piece",
      title: `Сдельно: ${row.piece_name} — ${fmt(row.rate ?? 0)} × ${formatAmount(row.quantity ?? 0)}`,
      detail: [row.comment, `внесено: ${by}`].filter(Boolean).join(" · "),
      source: null,
      amount: row.amount,
      lineId: row.id,
    };
  }
  if (row.kind === "fine" && row.shift_id) {
    return {
      key: row.id,
      kind: "fine",
      title: `Удержание: недостача кассы ${row.shift_day ? dayDot(row.shift_day) : ""}`.trim(),
      detail: [`смена ${row.shift_day ? dayDot(row.shift_day) : ""}${row.shift_point ? ` · ${row.shift_point}` : ""}`, row.comment, `внесено: ${by}`]
        .filter(Boolean)
        .join(" · "),
      source: null,
      amount: row.amount,
      lineId: row.id,
    };
  }
  if (row.kind === "correction") {
    const [year, number] = (row.for_month ?? "").split("-");
    const names = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
    return {
      key: row.id,
      kind: "correction",
      title: `Поправка за ${names[Number(number) - 1] ?? ""} ${year ?? ""}`.trim() + (row.comment ? `: ${row.comment}` : ""),
      detail: `внесено: ${by}`,
      source: null,
      amount: row.amount,
      lineId: row.id,
    };
  }
  const label = row.kind === "bonus" ? "Премия" : "Штраф";
  return {
    key: row.id,
    kind: row.kind,
    title: row.comment ? `${label}: ${row.comment}` : label,
    detail: `${row.kind === "bonus" ? "добавлено" : "внесено"}: ${by}`,
    source: null,
    amount: row.amount,
    lineId: row.id,
  };
}

/** Own sales by "userId|month". */
export type StaffSales = Map<string, StaffSalesRow[]>;

/** «3% от своих продаж»: till receipts and online orders of the employee, less goods brought back from them. */
function salesLine(employee: EmployeeRow, percent: number, base: "amount" | "margin", month: MonthKey, sales: StaffSales, unit: string): CalcLine {
  const margin = base === "margin";
  const title = `${fmt(percent)}% от ${margin ? "наценки своих продаж" : "своих продаж"}`;
  if (!employee.userId) {
    return { key: "sales", kind: "sales", title, detail: "у сотрудника нет входа в систему — своих продаж нет", source: "sales", amount: 0 };
  }
  const rows = sales.get(`${employee.userId}|${month}`) ?? [];
  const of = (kind: StaffSalesRow["kind"]) => rows.find((row) => row.kind === kind) ?? null;
  const value = (row: StaffSalesRow | null) => (row ? (margin ? row.margin : row.amount) : 0);
  const shop = of("shop");
  const online = of("online");
  const back = of("return");
  const total = round2(value(shop) + value(online) - value(back));
  const breakdown: Array<{ label: string; amount: number }> = [];
  if (shop) breakdown.push({ label: `${shop.count} ${plural(shop.count, "чек", "чека", "чеков")} в кассе`, amount: value(shop) });
  if (online) breakdown.push({ label: `${online.count} ${plural(online.count, "онлайн-заказ", "онлайн-заказа", "онлайн-заказов")}`, amount: value(online) });
  if (back) breakdown.push({ label: `${back.count} ${plural(back.count, "возврат", "возврата", "возвратов")} по своим продажам`, amount: -value(back) });

  let detail: string;
  if (rows.length === 0) detail = "продаж за месяц нет";
  else if (margin) {
    const noCost = round2((shop?.noCostAmount ?? 0) + (online?.noCostAmount ?? 0) - (back?.noCostAmount ?? 0));
    detail = `наценка — продажи минус закупочная цена: ${fmt(total)} ${unit}${noCost > 0 ? `; проданное без закупочной цены (${fmt(noCost)}) не вошло` : ""}`;
  } else {
    const sold = round2((shop?.amount ?? 0) + (online?.amount ?? 0));
    detail = back ? `продажи ${fmt(sold)} ${unit} − возвраты ${fmt(back.amount)} = ${fmt(total)}` : `продажи ${fmt(total)} ${unit}`;
  }
  return {
    key: "sales",
    kind: "sales",
    title,
    detail,
    source: "sales",
    amount: Math.round((total * percent) / 100),
    ...(breakdown.length > 0 ? { breakdown } : {}),
  };
}

/** The calculation of one open month. */
export function calculate(
  employee: EmployeeRow,
  scheme: Scheme | null,
  month: MonthKey,
  inputs: DayInputs & { revenue: Revenue; sales: StaffSales; lines: LineRow[]; unit: string },
): StatementDetails {
  const { cells, summary } = dayCells(employee, month, inputs);
  const lines: CalcLine[] = [];
  const unit = inputs.unit;
  const workDates = cells.filter((cell) => cell.code === "work").map((cell) => cell.date);

  if (scheme?.monthly) {
    const paidDays = summary.employed - summary.unpaid;
    const reasons: string[] = [];
    if (employee.hiredOn && employee.hiredOn > `${month}-01`) reasons.push(`работает с ${dayDot(employee.hiredOn)}`);
    if (employee.firedOn && employee.firedOn < cells[cells.length - 1].date) reasons.push(`до ${dayDot(employee.firedOn)}`);
    if (summary.unpaid) reasons.push(`без оплаты: ${summary.unpaid} ${dayWord(summary.unpaid)}`);
    lines.push({
      key: "monthly",
      kind: "monthly",
      title: `Оклад ${fmt(scheme.monthly)}`,
      detail: paidDays === summary.days ? "полный месяц" : `оплачено ${paidDays} из ${summary.days} ${ofDays(summary.days)}${reasons.length ? ` (${reasons.join(", ")})` : ""}`,
      source: null,
      amount: Math.round((scheme.monthly * paidDays) / summary.days),
    });
  }
  if (scheme?.dayRate) {
    lines.push({
      key: "day",
      kind: "day",
      title: `За выход: ${fmt(scheme.dayRate)} × ${summary.work} ${workWord(summary.work)}`,
      detail:
        summary.shiftWork === 0
          ? `по табелю: ${summary.work} ${workWord(summary.work)}`
          : summary.shiftWork === summary.work
            ? `по табелю: ${summary.work} ${workWord(summary.work)}, все — по кассовым сменам`
            : `по табелю: ${summary.work} ${workWord(summary.work)}, из них ${summary.shiftWork} — по кассовым сменам`,
      source: summary.shiftWork > 0 ? "shifts" : null,
      amount: round2(scheme.dayRate * summary.work),
    });
  }
  if (scheme?.percent && scheme.percentCategoryId) {
    const category = scheme.percentCategoryName ?? "выручка";
    let base = 0;
    let title: string;
    let detail: string;
    if (scheme.percentBase === "point" && scheme.percentPointId) {
      for (const date of workDates) base += revenueOn(inputs.revenue, scheme.percentCategoryId, date, scheme.percentPointId);
      title = `${fmt(scheme.percent)}% выручки «${scheme.percentPointName ?? "точки"}» в дни выходов`;
      detail = `выручка за ${workDates.length} ${dayWord(workDates.length)} — ${fmt(base)} ${unit}, статья «${category}»`;
    } else {
      const dates = cells.filter((cell) => cell.code !== null).map((cell) => cell.date);
      for (const date of dates) base += revenueOn(inputs.revenue, scheme.percentCategoryId, date, null);
      title = `${fmt(scheme.percent)}% выручки всех точек`;
      detail =
        dates.length === summary.days
          ? `выручка за месяц — ${fmt(base)} ${unit}, статья «${category}»`
          : `выручка за ${dates.length} ${dayWord(dates.length)} работы — ${fmt(base)} ${unit}, статья «${category}»`;
    }
    lines.push({ key: "percent", kind: "percent", title, detail, source: "cash", amount: Math.round((base * scheme.percent) / 100) });
  }
  if (scheme?.salesPercent) lines.push(salesLine(employee, scheme.salesPercent, scheme.salesBase ?? "amount", month, inputs.sales, unit));
  for (const row of inputs.lines) {
    if (row.employee_id === employee.id && row.month === month) lines.push(manualLine(row));
  }

  const tabelByDays = Boolean(scheme?.dayRate || scheme?.percentBase === "point" || !scheme?.monthly);
  const notes = [
    summary.unpaid ? `Н: ${summary.unpaid} ${dayWord(summary.unpaid)}` : null,
    summary.sick ? `Б: ${summary.sick} ${dayWord(summary.sick)}` : null,
    summary.vacation ? `О: ${summary.vacation} ${dayWord(summary.vacation)}` : null,
  ].filter(Boolean);
  return {
    employeeId: employee.id,
    fullName: employee.fullName,
    position: employee.position,
    pointName: employee.warehouseName,
    chips: schemeChips(scheme),
    tabel: tabelByDays
      ? `${summary.work} ${workWord(summary.work)}`
      : `${summary.employed - summary.unpaid} из ${summary.days} ${ofDays(summary.days)}`,
    tabelNote: notes.length ? notes.join(" · ") : null,
    days: summary,
    lines,
    accrued: round2(lines.reduce((total, line) => total + line.amount, 0)),
    bonuses: round2(lines.filter((line) => line.kind === "bonus").reduce((total, line) => total + line.amount, 0)),
    fines: round2(lines.filter((line) => line.kind === "fine").reduce((total, line) => total + line.amount, 0)),
    hasScheme: scheme !== null,
  };
}

// ---------------------------------------------------------------------------
// Every month
// ---------------------------------------------------------------------------

export type Ledger = {
  today: string;
  current: MonthKey;
  /** From the first month with a scheme, a line or a payout up to the current month. */
  months: MonthKey[];
  tabs: MonthTab[];
  closed: Map<MonthKey, ClosedMonth>;
  lastClosed: MonthKey | null;
  /** The first month that is not closed. */
  firstOpen: MonthKey;
  employees: Map<string, EmployeeRow>;
  schemes: Map<string, Scheme[]>;
  byMonth: Map<MonthKey, Map<string, EmployeeMonth>>;
  /** Inputs of the open months, for the timesheet. */
  dayInputs: DayInputs;
};

function monthsBetween(from: MonthKey, to: MonthKey): MonthKey[] {
  const months: MonthKey[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) months.push(month);
  return months;
}

export async function buildLedger(companyId: string, today: string, unit: string, runner: Runner = getPool()): Promise<Ledger> {
  const current = monthOf(today);
  const [employeesList, schemes, closed, statements, payments, lineStart] = await Promise.all([
    listEmployees(companyId, runner),
    listSchemes(runner, companyId),
    closedMonths(runner, companyId),
    statementsOf(runner, companyId),
    paymentsOf(runner, companyId),
    firstLineMonth(runner, companyId),
  ]);
  const employees = new Map(employeesList.map((employee) => [employee.id, employee]));

  const starts = [
    ...[...schemes.values()].flat().map((scheme) => scheme.validFrom),
    ...closed.keys(),
    ...payments.map((payment) => payment.month),
    ...(lineStart ? [lineStart] : []),
  ].filter((month) => month <= current);
  const first = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : current;
  const months = monthsBetween(first, current);
  const closedKeys = [...closed.keys()].sort();
  const lastClosed = closedKeys.length ? closedKeys[closedKeys.length - 1] : null;
  const firstOpen = lastClosed ? nextMonth(lastClosed) : first;

  // Inputs of the open months (a closed month keeps its statement).
  const openMonths = months.filter((month) => !closed.has(month));
  const from = `${openMonths[0] ?? current}-01`;
  const lastOpen = openMonths[openMonths.length - 1] ?? current;
  const to = `${lastOpen}-${String(daysInMonth(lastOpen)).padStart(2, "0")}`;
  const users = employeesList.map((employee) => employee.userId).filter((id): id is string => Boolean(id));
  const categories = [
    ...new Set(
      [...schemes.values()]
        .flat()
        .map((scheme) => scheme.percentCategoryId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const sellers = employeesList
    .filter((employee) => employee.userId && (schemes.get(employee.id) ?? []).some((scheme) => scheme.salesPercent))
    .map((employee) => employee.userId as string);
  const [manual, shiftRows, revenueRows, salesRows, lines] = await Promise.all([
    manualDays(runner, companyId, from, to),
    shiftDaysOf(runner, companyId, users, from, to),
    incomeByDay(runner, companyId, categories, from, to),
    staffSales(runner, companyId, sellers, from, to),
    linesFrom(runner, companyId, openMonths[0] ?? current),
  ]);
  const sales: StaffSales = new Map();
  for (const row of salesRows) {
    const key = `${row.userId}|${row.month}`;
    sales.set(key, [...(sales.get(key) ?? []), row]);
  }
  const shifts = new Map<string, Set<string>>();
  for (const row of shiftRows) {
    const set = shifts.get(row.userId) ?? new Set<string>();
    set.add(row.day);
    shifts.set(row.userId, set);
  }
  const revenue: Revenue = new Map();
  for (const row of revenueRows) {
    const byDate = revenue.get(row.categoryId) ?? new Map<string, Map<string, number>>();
    const byPoint = byDate.get(row.day) ?? new Map<string, number>();
    byPoint.set(row.warehouseId ?? "", (byPoint.get(row.warehouseId ?? "") ?? 0) + row.amount);
    byDate.set(row.day, byPoint);
    revenue.set(row.categoryId, byDate);
  }
  const dayInputs: DayInputs = { manual, shifts };

  const paymentsBy = new Map<string, Array<PaymentRow & { employeeId: string }>>();
  for (const payment of payments) {
    const key = `${payment.employeeId}|${payment.month}`;
    paymentsBy.set(key, [...(paymentsBy.get(key) ?? []), payment]);
  }

  const running = new Map<string, { balance: number; since: MonthKey | null }>();
  const byMonth = new Map<MonthKey, Map<string, EmployeeMonth>>();
  for (const month of months) {
    const details = new Map<string, StatementDetails>();
    const statement = statements.get(month);
    if (statement) {
      for (const [id, item] of statement) details.set(id, item);
    } else {
      for (const employee of employeesList) {
        const scheme = schemeAt(schemes.get(employee.id), month);
        const hasLines = lines.some((line) => line.employee_id === employee.id && line.month === month);
        if (!(scheme && employedInMonth(employee, month)) && !hasLines) continue;
        details.set(employee.id, calculate(employee, scheme, month, { ...dayInputs, revenue, sales, lines, unit }));
      }
    }
    // Those only paid or owed this month are listed too.
    const ids = new Set<string>(details.keys());
    for (const payment of payments) if (payment.month === month) ids.add(payment.employeeId);
    for (const [id, state] of running) if (Math.abs(state.balance) >= 0.005) ids.add(id);

    const rows = new Map<string, EmployeeMonth>();
    for (const id of ids) {
      const employee = employees.get(id);
      if (!employee) continue;
      const base: StatementDetails = details.get(id) ?? {
        employeeId: id,
        fullName: employee.fullName,
        position: employee.position,
        pointName: employee.warehouseName,
        chips: schemeChips(schemeAt(schemes.get(id), month)),
        tabel: "—",
        tabelNote: null,
        days: null,
        lines: [],
        accrued: 0,
        bonuses: 0,
        fines: 0,
        hasScheme: schemeAt(schemes.get(id), month) !== null,
      };
      const own: PaymentRow[] = (paymentsBy.get(`${id}|${month}`) ?? []).map((payment) => ({
        id: payment.id,
        kind: payment.kind,
        month: payment.month,
        amount: payment.amount,
        opDate: payment.opDate,
        operationNumber: payment.operationNumber,
        where: payment.where,
        cancelled: payment.cancelled,
      }));
      const paid = round2(own.filter((payment) => !payment.cancelled).reduce((total, payment) => total + payment.amount, 0));
      const state = running.get(id) ?? { balance: 0, since: null };
      const carry = round2(state.balance);
      rows.set(id, {
        ...base,
        // A closed month keeps its figures, but the card shows the employee's name as it is now.
        fullName: employee.fullName,
        paid,
        payments: own,
        carry,
        carryFrom: carry > 0 ? state.since : null,
        due: round2(base.accrued - paid + carry),
      });
      const balance = round2(state.balance + base.accrued - paid);
      running.set(id, { balance, since: balance > 0 ? (state.balance > 0 && state.since ? state.since : month) : null });
    }
    byMonth.set(month, rows);
  }

  const tabs: MonthTab[] = months.map((month) => ({ month, status: monthStatus(month, current, closed) }));
  return { today, current, months, tabs, closed, lastClosed, firstOpen, employees, schemes, byMonth, dayInputs };
}

export function monthStatus(month: MonthKey, current: MonthKey, closed: Map<MonthKey, unknown>): MonthStatus {
  if (closed.has(month)) return "closed";
  return month >= current ? "current" : "open";
}

/** Rows of a month, the way the screens list them: by name. */
export function monthRows(ledger: Ledger, month: MonthKey): EmployeeMonth[] {
  return [...(ledger.byMonth.get(month)?.values() ?? [])].sort((a, b) => a.fullName.localeCompare(b.fullName, "ru"));
}

/** Why the month cannot be closed; null — it can. */
export function closeBlockedReason(ledger: Ledger, month: MonthKey): string | null {
  if (ledger.closed.has(month)) return "Месяц уже закрыт.";
  if (month >= ledger.current) return "Месяц ещё идёт: закрыть можно после его окончания.";
  if (month !== ledger.firstOpen) return "Месяцы закрываются по порядку: сначала закройте более ранний месяц.";
  return null;
}
