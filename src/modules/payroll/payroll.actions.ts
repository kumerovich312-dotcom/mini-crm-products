"use server";

// «Зарплата»: the month, an employee's calculation, the timesheet, schemes, премии и штрафы,
// payouts and closing the month.

import type { PoolClient } from "pg";

import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import { actorName, cleanDate, cleanText, isUuid, parseAmount, requireUuid, sum } from "@/modules/money/access";
import { revenueCategories, salaryPayOptions, shiftDaysOf, shortagesOf, writeSalaryPayouts } from "@/modules/money/payouts";
import { operationNumber } from "@/modules/money/types";
import {
  buildLedger,
  closeBlockedReason,
  dayCells,
  deductedShifts,
  employedInMonth,
  isEmployedOn,
  manualDays,
  monthDates,
  monthRows,
  monthStatus,
  schemeAt,
  schemeChips,
  type Ledger,
  type StatementDetails,
} from "@/modules/payroll/ledger";
import {
  DAY_LABELS,
  PAYMENT_LABELS,
  daysInMonth,
  isDayCode,
  isMonthKey,
  monthLower,
  monthOf,
  monthSince,
  nextMonth,
  previousMonth,
  type DayCode,
  type EmployeeMonth,
  type EmployeePayrollData,
  type HistoryRow,
  type LineInput,
  type MonthKey,
  type PayFormData,
  type PayInput,
  type PayrollMonthData,
  type PayrollRights,
  type PayslipData,
  type SalaryTabData,
  type Scheme,
  type SchemeFormData,
  type SchemeInput,
  type TimesheetData,
} from "@/modules/payroll/types";
import { getEmployee } from "@/modules/staff/queries";
import { listWarehouses } from "@/modules/stock/warehouses";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit, recordAuditMany } from "@/server/audit";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

async function unitOf(companyId: string) {
  return currencyLabel((await getCompany(companyId)).currency);
}

function rightsOf(context: CompanyContext): PayrollRights {
  return {
    manage: has(context, "payroll.manage"),
    timesheet: has(context, "payroll.timesheet"),
    pay: has(context, "payroll.pay"),
    close: has(context, "payroll.close"),
  };
}

/** Edits of one company's payroll go one at a time, and never while a month is being closed. */
async function lockPayroll(client: PoolClient, companyId: string) {
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [`payroll:${companyId}`]);
}

/** The month asked for, or the one being calculated now. */
function pickMonth(ledger: Ledger, month: unknown): MonthKey {
  if (isMonthKey(month) && ledger.months.includes(month)) return month;
  return ledger.firstOpen < ledger.current && ledger.months.includes(ledger.firstOpen) ? ledger.firstOpen : ledger.current;
}

function requireOpenMonth(ledger: Ledger, month: MonthKey) {
  if (ledger.closed.has(month)) {
    throw new ActionError(`${capital(monthLower(month))} закрыт: его не правят. Поправку внесите в ${monthLower(ledger.firstOpen)}.`);
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function emptyRow(employee: { id: string; fullName: string; position: string | null; warehouseName: string | null }, scheme: Scheme | null): EmployeeMonth {
  return {
    employeeId: employee.id,
    fullName: employee.fullName,
    position: employee.position,
    pointName: employee.warehouseName,
    chips: schemeChips(scheme),
    tabel: "—",
    tabelNote: null,
    days: null,
    lines: [],
    accrued: 0,
    bonuses: 0,
    fines: 0,
    paid: 0,
    payments: [],
    carry: 0,
    carryFrom: null,
    due: 0,
    hasScheme: scheme !== null,
  };
}

function historyOf(ledger: Ledger, employeeId: string): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const month of [...ledger.months].reverse()) {
    const row = ledger.byMonth.get(month)?.get(employeeId);
    if (!row) continue;
    rows.push({ month, status: monthStatus(month, ledger.current, ledger.closed), accrued: row.accrued, paid: row.paid, rest: Math.round((row.accrued - row.paid) * 100) / 100 });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// The month
// ---------------------------------------------------------------------------

export async function loadPayrollMonth(month?: string | null): Promise<ActionResult<PayrollMonthData>> {
  return runAction("Payroll month load error", async () => {
    const context = await requirePermission("payroll.view");
    const today = todayInAppZone();
    const unit = await unitOf(context.companyId);
    const ledger = await buildLedger(context.companyId, today, unit);
    const chosen = pickMonth(ledger, month);
    const rows = monthRows(ledger, chosen);
    const listed = new Set(rows.map((row) => row.employeeId));
    const withoutScheme = [...ledger.employees.values()]
      .filter((employee) => !listed.has(employee.id) && employedInMonth(employee, chosen) && !schemeAt(ledger.schemes.get(employee.id), chosen))
      .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || a.fullName.localeCompare(b.fullName, "ru"))
      .map((employee) => ({ id: employee.id, fullName: employee.fullName, isOwner: employee.isOwner }));
    const closed = ledger.closed.get(chosen);
    const total = (pick: (row: EmployeeMonth) => number) => Math.round(rows.reduce((acc, row) => acc + pick(row), 0) * 100) / 100;
    return {
      month: chosen,
      status: monthStatus(chosen, ledger.current, ledger.closed),
      tabs: ledger.tabs,
      today,
      unit,
      rows,
      totals: {
        accrued: total((row) => row.accrued),
        paid: total((row) => row.paid),
        carry: total((row) => row.carry),
        due: total((row) => row.due),
        advances: total((row) => row.payments.filter((p) => p.kind === "advance" && !p.cancelled).reduce((acc, p) => acc + p.amount, 0)),
      },
      withoutScheme,
      closed: closed ? { at: closed.closedAt, byName: closed.closedByName } : null,
      closeBlocked: closeBlockedReason(ledger, chosen),
      rights: rightsOf(context),
    };
  });
}

export async function loadEmployeePayroll(employeeId: string, month?: string | null): Promise<ActionResult<EmployeePayrollData>> {
  return runAction("Employee payroll load error", async () => {
    const context = await requirePermission("payroll.view");
    const { companyId } = context;
    const id = requireUuid(employeeId, "Сотрудник не найден.");
    const today = todayInAppZone();
    const unit = await unitOf(companyId);
    const ledger = await buildLedger(companyId, today, unit);
    const employee = ledger.employees.get(id);
    if (!employee) throw new ActionError("Сотрудник не найден.", 404);
    const chosen = pickMonth(ledger, month);
    const scheme = schemeAt(ledger.schemes.get(id), chosen);
    const row = ledger.byMonth.get(chosen)?.get(id) ?? emptyRow(employee, scheme);

    let shortages: EmployeePayrollData["shortages"] = [];
    if (employee.userId) {
      const found = await shortagesOf(getPool(), companyId, [employee.userId], `${chosen}-01`, `${chosen}-${String(daysInMonth(chosen)).padStart(2, "0")}`);
      const deducted = await deductedShifts(getPool(), companyId, found.map((item) => item.shiftId));
      shortages = found.map((item) => ({
        shiftId: item.shiftId,
        day: item.day,
        pointName: item.pointName,
        amount: item.amount,
        operationNumber: item.operationNumber,
        deductedIn: deducted.get(item.shiftId) ?? null,
      }));
    }
    return {
      month: chosen,
      status: monthStatus(chosen, ledger.current, ledger.closed),
      tabs: ledger.tabs,
      today,
      unit,
      employee: { id, fullName: employee.fullName, position: employee.position, pointName: employee.warehouseName, phone: employee.phone },
      row,
      scheme,
      shortages,
      history: historyOf(ledger, id),
      firstOpenMonth: ledger.firstOpen,
      rights: rightsOf(context),
    };
  });
}

export async function loadPayslip(employeeId: string, month?: string | null): Promise<ActionResult<PayslipData>> {
  return runAction("Payslip load error", async () => {
    const context = await requirePermission("payroll.view");
    const { companyId } = context;
    const id = requireUuid(employeeId, "Сотрудник не найден.");
    const today = todayInAppZone();
    const company = await getCompany(companyId);
    const unit = currencyLabel(company.currency);
    const ledger = await buildLedger(companyId, today, unit);
    const employee = ledger.employees.get(id);
    if (!employee) throw new ActionError("Сотрудник не найден.", 404);
    const chosen = pickMonth(ledger, month);
    const row = ledger.byMonth.get(chosen)?.get(id) ?? emptyRow(employee, schemeAt(ledger.schemes.get(id), chosen));

    let tabelNote: string | null = row.tabel === "—" ? null : `Табель: ${row.tabel}${row.tabelNote ? ` · ${row.tabelNote}` : ""}`;
    if (!ledger.closed.has(chosen) && row.days) {
      const { cells } = dayCells(employee, chosen, ledger.dayInputs);
      const offDays = cells.filter((cell) => cell.code === "off").map((cell) => Number(cell.date.slice(8)));
      if (offDays.length && offDays.length <= 16) tabelNote = `${tabelNote ?? "Табель"} (выходные: ${offDays.join(", ")})`;
    }
    return {
      companyName: company.name,
      unit,
      month: chosen,
      status: monthStatus(chosen, ledger.current, ledger.closed),
      employee: { id, fullName: employee.fullName, position: employee.position, pointName: employee.warehouseName, phone: employee.phone },
      row,
      tabelNote,
    };
  });
}

// ---------------------------------------------------------------------------
// The timesheet
// ---------------------------------------------------------------------------

export async function loadTimesheet(month?: string | null, point?: string | null): Promise<ActionResult<TimesheetData>> {
  return runAction("Timesheet load error", async () => {
    const context = await requireCompany();
    if (!has(context, "payroll.timesheet") && !has(context, "payroll.view")) throw new ActionError("Недостаточно прав для этого действия.", 403);
    const { companyId } = context;
    const today = todayInAppZone();
    const unit = await unitOf(companyId);
    const ledger = await buildLedger(companyId, today, unit);
    const chosen = pickMonth(ledger, month);
    const dates = monthDates(chosen);
    const from = dates[0];
    const to = dates[dates.length - 1];
    const employees = [...ledger.employees.values()];
    const users = employees.map((employee) => employee.userId).filter((value): value is string => Boolean(value));
    const [manual, shiftRows, warehouses] = await Promise.all([
      manualDays(getPool(), companyId, from, to),
      shiftDaysOf(getPool(), companyId, users, from, to),
      listWarehouses(companyId),
    ]);
    const shifts = new Map<string, Set<string>>();
    for (const row of shiftRows) shifts.set(row.userId, (shifts.get(row.userId) ?? new Set<string>()).add(row.day));

    const pointId = isUuid(point) && warehouses.some((item) => item.id === point) ? point : null;
    const rows = employees
      .filter((employee) => {
        const scheme = schemeAt(ledger.schemes.get(employee.id), chosen);
        if (!employedInMonth(employee, chosen)) return false;
        if (employee.isOwner && !scheme) return false;
        return !pointId || employee.warehouseId === pointId;
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, "ru"))
      .map((employee) => {
        const { cells, summary } = dayCells(employee, chosen, { manual, shifts });
        return {
          employeeId: employee.id,
          fullName: employee.fullName,
          position: employee.position,
          pointName: employee.warehouseName,
          cells,
          days: summary,
          hasScheme: schemeAt(ledger.schemes.get(employee.id), chosen) !== null,
        };
      });
    const status = monthStatus(chosen, ledger.current, ledger.closed);
    return {
      month: chosen,
      status,
      tabs: ledger.tabs,
      today,
      days: dates.map((date) => {
        const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
        return { date, day: Number(date.slice(8)), weekday: WEEKDAYS[weekday], weekend: weekday === 0 || weekday === 6 };
      }),
      rows,
      points: warehouses.filter((item) => !item.archivedAt).map((item) => ({ id: item.id, name: item.name })),
      point: pointId,
      canEdit: has(context, "payroll.timesheet") && status !== "closed",
    };
  });
}

/** Sets a day of the timesheet; null — back to what the cash shifts say. */
export async function setTimesheetDay(input: { employeeId: string; date: string; code: DayCode | null }): Promise<ActionResult<{ code: DayCode }>> {
  return runAction("Timesheet day error", async () => {
    const context = await requirePermission("payroll.timesheet");
    const { companyId } = context;
    const employeeId = requireUuid(input?.employeeId, "Сотрудник не найден.");
    const date = cleanDate(input.date, "День");
    const code = input.code === null ? null : isDayCode(input.code) ? input.code : null;
    if (input.code !== null && code === null) throw new ActionError("Неизвестная отметка табеля.");
    const today = todayInAppZone();
    if (monthOf(date) > monthOf(today)) throw new ActionError("Табель следующего месяца ещё не ведут.");

    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const employee = await getEmployee(companyId, employeeId, client);
      if (!employee) throw new ActionError("Сотрудник не найден.", 404);
      if (!isEmployedOn(employee, date)) throw new ActionError("В этот день сотрудник у вас не работал.");
      const closed = await client.query("select 1 from payroll_periods where company_id = $1 and month >= date_trunc('month', $2::date)", [companyId, date]);
      if (closed.rowCount) throw new ActionError("Месяц закрыт: табель не меняется.");

      const shift = employee.userId ? await shiftDaysOf(client, companyId, [employee.userId], date, date) : [];
      const auto: DayCode = shift.length ? "work" : "off";
      const before = await client.query<{ code: DayCode }>(
        "select code from timesheet_days where company_id = $1 and employee_id = $2 and day = $3",
        [companyId, employeeId, date],
      );
      const was: DayCode = before.rows[0]?.code ?? auto;
      const next = code ?? auto;
      if (next === auto) {
        await client.query("delete from timesheet_days where company_id = $1 and employee_id = $2 and day = $3", [companyId, employeeId, date]);
      } else {
        await client.query(
          `insert into timesheet_days (company_id, employee_id, day, code, updated_by)
           values ($1, $2, $3, $4, $5)
           on conflict (company_id, employee_id, day) do update set code = excluded.code, updated_by = excluded.updated_by, updated_at = now()`,
          [companyId, employeeId, date, next, context.userId],
        );
      }
      if (was !== next) {
        await recordAudit(
          context,
          {
            action: "payroll.timesheet",
            entityType: "employee",
            entityId: employeeId,
            summary: `Табель: ${employee.fullName}, ${date.split("-").reverse().join(".")} — ${DAY_LABELS[next]} (было: ${DAY_LABELS[was]})`,
            details: { date, from: was, to: next },
          },
          client,
        );
      }
      return { code: next };
    });
  });
}

// ---------------------------------------------------------------------------
// Schemes
// ---------------------------------------------------------------------------

async function schemeForm(
  context: CompanyContext,
  ledger: Ledger,
  employee: { id: string; fullName: string; warehouseId: string | null; userId: string | null },
): Promise<SchemeFormData> {
  const { companyId } = context;
  const [warehouses, categories] = await Promise.all([listWarehouses(companyId), revenueCategories(companyId)]);
  const list = ledger.schemes.get(employee.id) ?? [];
  const scheme = schemeAt(list, nextMonth(ledger.current)) ?? null;
  // A new version may start with the first month that is not closed; without closed months — up to three months back.
  let start = ledger.lastClosed ? nextMonth(ledger.lastClosed) : previousMonth(previousMonth(previousMonth(ledger.current)));
  if (start > ledger.current) start = ledger.current;
  const months: MonthKey[] = [];
  for (let month = start; month <= nextMonth(ledger.current); month = nextMonth(month)) months.push(month);
  const visible = categories.filter((category) => !category.hidden);
  return {
    employeeId: employee.id,
    employeeName: employee.fullName,
    scheme,
    months,
    defaultMonth: ledger.current,
    points: warehouses.filter((item) => !item.archivedAt).map((item) => ({ id: item.id, name: item.name })),
    categories: visible.map((category) => ({ id: category.id, name: category.name })),
    defaultCategoryId: (visible.find((category) => category.name.toLowerCase() === "выручка магазина") ?? visible[0])?.id ?? null,
    defaultPointId: employee.warehouseId,
    hasLogin: Boolean(employee.userId),
    lastClosed: ledger.lastClosed,
  };
}

export async function loadSalaryTab(employeeId: string): Promise<ActionResult<SalaryTabData>> {
  return runAction("Salary tab load error", async () => {
    const context = await requirePermission("payroll.view");
    const id = requireUuid(employeeId, "Сотрудник не найден.");
    const today = todayInAppZone();
    const unit = await unitOf(context.companyId);
    const ledger = await buildLedger(context.companyId, today, unit);
    const employee = ledger.employees.get(id);
    if (!employee) throw new ActionError("Сотрудник не найден.", 404);
    const list = ledger.schemes.get(id) ?? [];
    const scheme = schemeAt(list, ledger.current);
    const index = scheme ? list.findIndex((item) => item.id === scheme.id) : -1;
    return {
      scheme,
      previous: index > 0 ? list[index - 1] : null,
      next: list.find((item) => item.validFrom > ledger.current) ?? null,
      history: historyOf(ledger, id),
      form: await schemeForm(context, ledger, employee),
      canManage: has(context, "payroll.manage"),
      today,
      unit,
    };
  });
}

function parsePercent(value: unknown): number | null {
  const text = String(value ?? "")
    .replace(/[\s%]/g, "")
    .replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  return number > 0 && number <= 100 ? number : null;
}

function optionalAmount(value: unknown, label: string): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const amount = parseAmount(value);
  if (amount === null) throw new ActionError(`${label}: укажите сумму больше нуля, копейки — не больше двух знаков.`);
  return amount;
}

function schemeText(
  scheme: Pick<Scheme, "monthly" | "dayRate" | "percent" | "percentBase" | "percentPointName" | "salesPercent" | "salesBase" | "pieces" | "advance">,
): string {
  const parts = [
    scheme.monthly ? `оклад ${sum(scheme.monthly)}` : null,
    scheme.dayRate ? `${sum(scheme.dayRate)} за выход` : null,
    scheme.percent ? `${sum(scheme.percent)}% выручки ${scheme.percentBase === "point" ? `«${scheme.percentPointName ?? "точки"}» в дни выходов` : "всех точек"}` : null,
    scheme.salesPercent ? `${sum(scheme.salesPercent)}% ${scheme.salesBase === "margin" ? "от наценки своих продаж" : "от своих продаж"}` : null,
    ...scheme.pieces.map((piece) => `${piece.name} — ${sum(piece.rate)}`),
    scheme.advance ? `аванс ${sum(scheme.advance)}` : null,
  ].filter(Boolean);
  return parts.join(", ") || "ничего";
}

export async function saveScheme(input: SchemeInput): Promise<ActionResult<{ validFrom: MonthKey }>> {
  return runAction("Salary scheme save error", async () => {
    const context = await requirePermission("payroll.manage");
    const { companyId } = context;
    const employeeId = requireUuid(input?.employeeId, "Сотрудник не найден.");
    if (!isMonthKey(input.validFrom)) throw new ActionError("Укажите, с какого месяца действует схема.");
    const monthly = optionalAmount(input.monthly, "Оклад");
    const dayRate = optionalAmount(input.dayRate, "За выход");
    const advance = optionalAmount(input.advance, "Обычный аванс");
    const percentText = String(input.percent ?? "").trim();
    const percent = percentText ? parsePercent(percentText) : null;
    if (percentText && percent === null) throw new ActionError("Процент: число от 0,01 до 100.");
    const percentBase: "point" | "all" | null = percent === null ? null : input.percentBase === "all" ? "all" : "point";
    const salesText = String(input.salesPercent ?? "").trim();
    const salesPercent = salesText ? parsePercent(salesText) : null;
    if (salesText && salesPercent === null) throw new ActionError("Процент от своих продаж: число от 0,01 до 100.");
    const salesBase: "amount" | "margin" | null = salesPercent === null ? null : input.salesBase === "margin" ? "margin" : "amount";
    const pieces: Array<{ name: string; rate: number }> = [];
    for (const piece of Array.isArray(input.pieces) ? input.pieces : []) {
      const name = cleanText(piece?.name, "Сдельная работа", 80);
      const rateText = String(piece?.rate ?? "").trim();
      if (!name && !rateText) continue;
      if (!name) throw new ActionError("Сдельно: укажите, за что платите.");
      const rate = parseAmount(rateText);
      if (rate === null) throw new ActionError(`Сдельно: ставка за «${name}» — сумма больше нуля.`);
      if (pieces.some((item) => item.name.toLowerCase() === name.toLowerCase())) throw new ActionError(`Сдельно: «${name}» указано дважды.`);
      pieces.push({ name, rate });
    }
    if (pieces.length > 20) throw new ActionError("Сдельно: не больше 20 работ.");
    if (!monthly && !dayRate && !percent && !salesPercent && pieces.length === 0) {
      throw new ActionError("Выберите хотя бы одну часть: оклад, за выход, процент или сдельно.");
    }
    const today = todayInAppZone();
    const unit = await unitOf(companyId);

    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const ledger = await buildLedger(companyId, today, unit, client);
      const employee = ledger.employees.get(employeeId);
      if (!employee) throw new ActionError("Сотрудник не найден.", 404);
      const form = await schemeForm(context, ledger, employee);
      if (!form.months.includes(input.validFrom)) {
        throw new ActionError(
          ledger.lastClosed && input.validFrom <= ledger.lastClosed
            ? `${capital(monthLower(ledger.lastClosed))} закрыт: схему можно менять ${monthSince(nextMonth(ledger.lastClosed))}.`
            : "Выберите месяц из списка.",
        );
      }
      let pointId: string | null = null;
      let pointName: string | null = null;
      let categoryId: string | null = null;
      if (percent !== null) {
        const category = form.categories.find((item) => item.id === input.percentCategoryId);
        if (!category) throw new ActionError("Процент: выберите статью выручки.");
        categoryId = category.id;
        if (percentBase === "point") {
          const point = form.points.find((item) => item.id === input.percentPointId);
          if (!point) throw new ActionError("Процент: выберите точку.");
          pointId = point.id;
          pointName = point.name;
        }
      }

      const existing = (ledger.schemes.get(employeeId) ?? []).find((item) => item.validFrom === input.validFrom) ?? null;
      const before = schemeAt(ledger.schemes.get(employeeId), input.validFrom);
      let schemeId: string;
      if (existing) {
        await client.query(
          `update salary_schemes set monthly = $3, day_rate = $4, percent = $5, percent_base = $6, percent_point_id = $7,
                  percent_category_id = $8, sales_percent = $9, sales_base = $10, advance = $11, updated_by = $12
           where company_id = $1 and id = $2`,
          [companyId, existing.id, monthly, dayRate, percent, percentBase, pointId, categoryId, salesPercent, salesBase, advance, context.userId],
        );
        await client.query("delete from salary_scheme_pieces where company_id = $1 and scheme_id = $2", [companyId, existing.id]);
        schemeId = existing.id;
      } else {
        const created = await client.query<{ id: string }>(
          `insert into salary_schemes (company_id, employee_id, valid_from, monthly, day_rate, percent, percent_base, percent_point_id,
                                       percent_category_id, sales_percent, sales_base, advance, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           returning id`,
          [
            companyId,
            employeeId,
            `${input.validFrom}-01`,
            monthly,
            dayRate,
            percent,
            percentBase,
            pointId,
            categoryId,
            salesPercent,
            salesBase,
            advance,
            context.userId,
          ],
        );
        schemeId = created.rows[0].id;
      }
      for (const [index, piece] of pieces.entries()) {
        await client.query(
          "insert into salary_scheme_pieces (company_id, scheme_id, name, rate, sort_order) values ($1, $2, $3, $4, $5)",
          [companyId, schemeId, piece.name, piece.rate, index],
        );
      }
      const after = { monthly, dayRate, percent, percentBase, percentPointName: pointName, salesPercent, salesBase, pieces, advance };
      await recordAudit(
        context,
        {
          action: "payroll.scheme",
          entityType: "employee",
          entityId: employeeId,
          summary: `Схема оплаты «${employee.fullName}» ${monthSince(input.validFrom)} ${input.validFrom.slice(0, 4)}: ${schemeText(after)}${before ? ` (было: ${schemeText(before)})` : ""}`,
          details: {
            validFrom: input.validFrom,
            before: before
              ? {
                  validFrom: before.validFrom,
                  monthly: before.monthly,
                  dayRate: before.dayRate,
                  percent: before.percent,
                  percentBase: before.percentBase,
                  point: before.percentPointName,
                  salesPercent: before.salesPercent,
                  salesBase: before.salesBase,
                  pieces: before.pieces,
                  advance: before.advance,
                }
              : null,
            after: { monthly, dayRate, percent, percentBase, point: pointName, salesPercent, salesBase, pieces, advance },
          },
        },
        client,
      );
      return { validFrom: input.validFrom };
    });
  });
}

/** Removes the version that starts with this month (the one before works again). */
export async function deleteScheme(employeeId: string, validFrom: string): Promise<ActionResult<null>> {
  return runAction("Salary scheme delete error", async () => {
    const context = await requirePermission("payroll.manage");
    const { companyId } = context;
    const id = requireUuid(employeeId, "Сотрудник не найден.");
    if (!isMonthKey(validFrom)) throw new ActionError("Схема не найдена.", 404);
    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const employee = await getEmployee(companyId, id, client);
      if (!employee) throw new ActionError("Сотрудник не найден.", 404);
      const closed = await client.query("select 1 from payroll_periods where company_id = $1 and month >= $2::date", [companyId, `${validFrom}-01`]);
      if (closed.rowCount) throw new ActionError("По этой схеме уже закрыт месяц: её не удаляют. Задайте новую с открытого месяца.");
      const deleted = await client.query(
        "delete from salary_schemes where company_id = $1 and employee_id = $2 and valid_from = $3 returning id",
        [companyId, id, `${validFrom}-01`],
      );
      if (!deleted.rowCount) throw new ActionError("Схема не найдена. Обновите страницу.", 404);
      await recordAudit(
        context,
        {
          action: "payroll.scheme_delete",
          entityType: "employee",
          entityId: id,
          summary: `Удалена схема оплаты «${employee.fullName}» ${monthSince(validFrom)} ${validFrom.slice(0, 4)}`,
          details: { validFrom },
        },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Премии, штрафы, сдельно, поправки
// ---------------------------------------------------------------------------

function parseQuantity(value: unknown): number | null {
  const text = String(value ?? "")
    .replace(/\s/g, "")
    .replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(text)) return null;
  const number = Number(text);
  return number > 0 && number < 1e9 ? number : null;
}

export async function addPayrollLine(input: LineInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Payroll line add error", async () => {
    const context = await requirePermission("payroll.manage");
    const { companyId } = context;
    const employeeId = requireUuid(input?.employeeId, "Сотрудник не найден.");
    const kind = input.kind;
    if (!["bonus", "fine", "piece", "correction"].includes(kind)) throw new ActionError("Неизвестная строка расчёта.");
    if (!isMonthKey(input.month)) throw new ActionError("Месяц не найден.");
    const comment = cleanText(input.comment, "Комментарий", 300);
    const today = todayInAppZone();
    const unit = await unitOf(companyId);

    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const ledger = await buildLedger(companyId, today, unit, client);
      const employee = ledger.employees.get(employeeId);
      if (!employee) throw new ActionError("Сотрудник не найден.", 404);

      let month = input.month;
      let amount: number;
      let pieceName: string | null = null;
      let quantity: number | null = null;
      let rate: number | null = null;
      let shiftId: string | null = null;
      let forMonth: string | null = null;
      const text = comment;
      if (kind === "correction") {
        if (!isMonthKey(input.forMonth) || !ledger.closed.has(input.forMonth)) throw new ActionError("Поправка делается к закрытому месяцу.");
        forMonth = input.forMonth;
        month = ledger.firstOpen;
        if (!text) throw new ActionError("Поправка: напишите, что исправляете.");
        const value = parseAmount(input.amount);
        if (value === null) throw new ActionError("Поправка: укажите сумму больше нуля.");
        amount = input.negative ? -value : value;
      } else {
        if (month > ledger.current) throw new ActionError("Этот месяц ещё не начался.");
        requireOpenMonth(ledger, month);
        if (kind === "piece") {
          const scheme = schemeAt(ledger.schemes.get(employeeId), month);
          pieceName = cleanText(input.pieceName, "Работа", 80);
          if (!pieceName) throw new ActionError("Сдельно: выберите работу.");
          const known = scheme?.pieces.find((piece) => piece.name.toLowerCase() === pieceName!.toLowerCase());
          rate = known ? known.rate : parseAmount(input.rate);
          if (rate === null) throw new ActionError("Сдельно: укажите ставку.");
          if (known) pieceName = known.name;
          quantity = parseQuantity(input.quantity);
          if (quantity === null) throw new ActionError("Сдельно: укажите количество больше нуля (до трёх знаков после запятой).");
          amount = Math.round(quantity * rate * 100) / 100;
          if (amount <= 0) throw new ActionError("Сдельно: сумма получилась нулевой.");
        } else {
          const value = parseAmount(input.amount);
          if (value === null) throw new ActionError("Сумма: укажите число больше нуля, копейки — не больше двух знаков.");
          amount = kind === "fine" ? -value : value;
          if (kind === "fine" && input.shiftId) {
            shiftId = requireUuid(input.shiftId, "Смена не найдена.");
            if (!employee.userId) throw new ActionError("У сотрудника нет входа в систему — кассовых смен у него нет.");
            const shortages = await shortagesOf(client, companyId, [employee.userId], "2000-01-01", today);
            const shortage = shortages.find((item) => item.shiftId === shiftId);
            if (!shortage) throw new ActionError("Недостача этой смены не найдена или её операция отменена.");
            if (value > shortage.amount) throw new ActionError(`Удержать можно не больше недостачи: ${sum(shortage.amount)} ${unit}.`);
          } else if (kind === "fine" && !text) {
            throw new ActionError("Штраф: напишите, за что.");
          }
        }
      }

      const created = await client.query<{ id: string }>(
        `insert into payroll_lines (company_id, employee_id, month, kind, amount, piece_name, quantity, rate, shift_id, for_month, comment,
                                    created_by, created_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning id`,
        [
          companyId,
          employeeId,
          `${month}-01`,
          kind,
          amount,
          pieceName,
          quantity,
          rate,
          shiftId,
          forMonth ? `${forMonth}-01` : null,
          text,
          context.userId,
          actorName(context),
        ],
      );
      const what =
        kind === "bonus"
          ? "Премия"
          : kind === "fine"
            ? shiftId
              ? "Удержание недостачи кассы"
              : "Штраф"
            : kind === "piece"
              ? `Сдельно: ${pieceName} × ${quantity}`
              : `Поправка за ${monthLower(forMonth!)}`;
      await recordAudit(
        context,
        {
          action: "payroll.line_add",
          entityType: "employee",
          entityId: employeeId,
          summary: `${what} «${employee.fullName}» ${monthLower(month)}: ${amount > 0 ? "+" : "−"}${sum(Math.abs(amount))} ${unit}${text ? ` — ${text}` : ""}`,
          details: { month, kind, amount, pieceName, quantity, rate, shiftId, forMonth, comment: text },
        },
        client,
      );
      return { id: created.rows[0].id };
    });
  });
}

export async function deletePayrollLine(id: string): Promise<ActionResult<null>> {
  return runAction("Payroll line delete error", async () => {
    const context = await requirePermission("payroll.manage");
    const { companyId } = context;
    const lineId = requireUuid(id, "Строка не найдена.");
    const unit = await unitOf(companyId);
    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const found = await client.query<{ employee_id: string; month: string; kind: string; amount: number; comment: string | null; piece_name: string | null; closed: boolean }>(
        `select l.employee_id, to_char(l.month, 'YYYY-MM') as month, l.kind, l.amount, l.comment, l.piece_name,
                exists (select 1 from payroll_periods p where p.company_id = l.company_id and p.month >= l.month) as closed
         from payroll_lines l where l.company_id = $1 and l.id = $2`,
        [companyId, lineId],
      );
      const line = found.rows[0];
      if (!line) throw new ActionError("Строка не найдена. Обновите страницу.", 404);
      if (line.closed) throw new ActionError("Месяц закрыт: строку не удалить. Внесите поправку в следующий месяц.");
      const employee = await getEmployee(companyId, line.employee_id, client);
      await client.query("delete from payroll_lines where company_id = $1 and id = $2", [companyId, lineId]);
      const label = { bonus: "премия", fine: "штраф", piece: "сдельно", correction: "поправка" }[line.kind] ?? line.kind;
      await recordAudit(
        context,
        {
          action: "payroll.line_delete",
          entityType: "employee",
          entityId: line.employee_id,
          summary: `Удалена строка «${employee?.fullName ?? ""}» ${monthLower(line.month)}: ${label} ${line.amount > 0 ? "+" : "−"}${sum(Math.abs(line.amount))} ${unit}${line.comment ? ` — ${line.comment}` : ""}`,
          details: { month: line.month, kind: line.kind, amount: line.amount, comment: line.comment, pieceName: line.piece_name },
        },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------

export async function loadPayForm(month?: string | null): Promise<ActionResult<PayFormData>> {
  return runAction("Payroll pay form error", async () => {
    const context = await requirePermission("payroll.pay");
    const today = todayInAppZone();
    const unit = await unitOf(context.companyId);
    const [ledger, pay] = await Promise.all([buildLedger(context.companyId, today, unit), salaryPayOptions(context, today)]);
    const salaryMonth = pickMonth(ledger, month);
    const advanceMonth = ledger.current;
    const salary = monthRows(ledger, salaryMonth).map((row) => ({
      employeeId: row.employeeId,
      fullName: row.fullName,
      suggested: Math.max(0, row.due),
      due: row.due,
      note: row.due < 0 ? `переплата ${sum(-row.due)}` : `к выплате ${sum(row.due)}`,
    }));
    const advance = monthRows(ledger, advanceMonth)
      .filter((row) => row.hasScheme)
      .map((row) => {
        const scheme = schemeAt(ledger.schemes.get(row.employeeId), advanceMonth);
        const advancePaid = row.payments.filter((p) => p.kind === "advance" && !p.cancelled).reduce((acc, p) => acc + p.amount, 0);
        return {
          employeeId: row.employeeId,
          fullName: row.fullName,
          suggested: Math.max(0, (scheme?.advance ?? 0) - advancePaid),
          due: row.due,
          note: [
            scheme?.advance ? `аванс ${sum(scheme.advance)}` : "аванс не задан",
            advancePaid > 0 ? `выдано ${sum(advancePaid)}` : null,
          ]
            .filter(Boolean)
            .join(" · "),
        };
      });
    return { today, unit, salaryMonth, advanceMonth, salary, advance, options: pay.options, defaultPay: pay.defaultPay };
  });
}

export async function payPayroll(input: PayInput): Promise<ActionResult<{ count: number; total: number; numbers: number[] }>> {
  return runAction("Payroll pay error", async () => {
    const context = await requirePermission("payroll.pay");
    const { companyId } = context;
    const kind = input?.kind;
    if (kind !== "advance" && kind !== "salary") throw new ActionError("Выберите: зарплата или аванс.");
    if (!isMonthKey(input.month)) throw new ActionError("Месяц не найден.");
    const today = todayInAppZone();
    if (input.month > monthOf(today)) throw new ActionError("Этот месяц ещё не начался.");
    const opDate = cleanDate(input.opDate);
    if (opDate > today) throw new ActionError("Дата не может быть позже сегодняшней.");
    const items: Array<{ employeeId: string; amount: number }> = [];
    for (const item of Array.isArray(input.items) ? input.items : []) {
      const employeeId = requireUuid(item?.employeeId, "Сотрудник не найден.");
      if (items.some((existing) => existing.employeeId === employeeId)) continue;
      const amount = parseAmount(item.amount);
      if (amount === null) throw new ActionError("Сумма каждому: число больше нуля, копейки — не больше двух знаков.");
      items.push({ employeeId, amount });
    }
    if (items.length === 0) throw new ActionError("Отметьте, кому выплатить.");
    if (items.length > 200) throw new ActionError("За раз — не больше 200 человек.");
    const unit = await unitOf(companyId);
    const label = `${PAYMENT_LABELS[kind]} за ${monthLower(input.month)}`;

    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const names = new Map<string, string>();
      for (const item of items) {
        const employee = await getEmployee(companyId, item.employeeId, client);
        if (!employee) throw new ActionError("Сотрудник не найден. Обновите страницу.", 404);
        names.set(item.employeeId, employee.fullName);
      }
      const written = await writeSalaryPayouts(client, context, {
        pay: input.pay,
        opDate,
        unit,
        items: items.map((item) => ({ employeeId: item.employeeId, employeeName: names.get(item.employeeId)!, amount: item.amount, comment: label })),
      });
      for (const [index, item] of items.entries()) {
        await client.query(
          "insert into payroll_payments (company_id, employee_id, month, kind, amount, operation_id) values ($1, $2, $3, $4, $5, $6)",
          [companyId, item.employeeId, `${input.month}-01`, kind, item.amount, written.operations[index].id],
        );
      }
      await recordAuditMany(
        context,
        items.map((item, index) => ({
          action: "payroll.pay",
          entityType: "employee",
          entityId: item.employeeId,
          summary: `${label} «${names.get(item.employeeId)}»: ${sum(item.amount)} ${unit}, ${written.where}, операция № ${operationNumber(written.operations[index].number)}`,
          details: { kind, month: input.month, amount: item.amount, opDate, place: written.where, operation: written.operations[index].number },
        })),
        client,
      );
      const total = Math.round(items.reduce((acc, item) => acc + item.amount, 0) * 100) / 100;
      return { count: items.length, total, numbers: written.operations.map((op) => op.number) };
    });
  });
}

// ---------------------------------------------------------------------------
// Closing a month
// ---------------------------------------------------------------------------

export async function closePayrollMonth(month: string): Promise<ActionResult<{ debt: number }>> {
  return runAction("Payroll close error", async () => {
    const context = await requirePermission("payroll.close");
    const { companyId } = context;
    if (!isMonthKey(month)) throw new ActionError("Месяц не найден.");
    const today = todayInAppZone();
    const unit = await unitOf(companyId);
    return withTransaction(async (client) => {
      await lockPayroll(client, companyId);
      const ledger = await buildLedger(companyId, today, unit, client);
      if (!ledger.months.includes(month)) throw new ActionError("В этом месяце зарплату не считали.");
      const blocked = closeBlockedReason(ledger, month);
      if (blocked) throw new ActionError(blocked);
      const rows = monthRows(ledger, month);
      const round = (value: number) => Math.round(value * 100) / 100;
      const accrued = round(rows.reduce((acc, row) => acc + row.accrued, 0));
      const paid = round(rows.reduce((acc, row) => acc + row.paid, 0));
      const debt = round(rows.reduce((acc, row) => acc + row.due, 0));
      await client.query(
        `insert into payroll_periods (company_id, month, accrued, paid, debt, closed_by, closed_by_name)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [companyId, `${month}-01`, accrued, paid, debt, context.userId, actorName(context)],
      );
      for (const row of rows) {
        const details: StatementDetails = {
          employeeId: row.employeeId,
          fullName: row.fullName,
          position: row.position,
          pointName: row.pointName,
          chips: row.chips,
          tabel: row.tabel,
          tabelNote: row.tabelNote,
          days: row.days,
          lines: row.lines.map((line) => ({ ...line, lineId: null })),
          accrued: row.accrued,
          bonuses: row.bonuses,
          fines: row.fines,
          hasScheme: row.hasScheme,
        };
        await client.query(
          "insert into payroll_statements (company_id, month, employee_id, accrued, details) values ($1, $2, $3, $4, $5)",
          [companyId, `${month}-01`, row.employeeId, row.accrued, JSON.stringify(details)],
        );
      }
      const owing = rows.filter((row) => row.due > 0).map((row) => `${row.fullName} — ${sum(row.due)}`);
      await recordAudit(
        context,
        {
          action: "payroll.close",
          entityType: "payroll_period",
          entityId: month,
          summary:
            `Закрыт ${monthLower(month)}: начислено ${sum(accrued)} ${unit}, выплачено ${sum(paid)} ${unit}` +
            (debt > 0 ? `, долг ${sum(debt)} ${unit} переходит дальше` : ""),
          details: { month, accrued, paid, debt, employees: rows.length, owing },
        },
        client,
      );
      return { debt };
    });
  });
}
