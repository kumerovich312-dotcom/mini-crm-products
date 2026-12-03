// Payroll: types and labels shared by the server and the screens. Pure data: safe in client components.

/** A day of the timesheet: выход, выходной, Н (без оплаты), Б (больничный), О (отпуск). */
export type DayCode = "work" | "off" | "unpaid" | "sick" | "vacation";

export const DAY_CODES: readonly DayCode[] = ["work", "off", "unpaid", "sick", "vacation"];

export const DAY_LETTERS: Record<DayCode, string> = { work: "В", off: "·", unpaid: "Н", sick: "Б", vacation: "О" };

export const DAY_LABELS: Record<DayCode, string> = {
  work: "выход",
  off: "выходной",
  unpaid: "без оплаты",
  sick: "больничный",
  vacation: "отпуск",
};

/** What a click on a cell of the timesheet does: выходной → В → Н → Б → О → выходной. */
export const DAY_NEXT: Record<DayCode, DayCode> = { off: "work", work: "unpaid", unpaid: "sick", sick: "vacation", vacation: "off" };

export function isDayCode(value: unknown): value is DayCode {
  return typeof value === "string" && (DAY_CODES as readonly string[]).includes(value);
}

/** "2026-11" — a month as the screens and links pass it. */
export type MonthKey = string;

/** closed — closed, nothing changes; open — ended, being calculated («считаем»); current — goes on («идёт»). */
export type MonthStatus = "closed" | "open" | "current";

export type MonthTab = { month: MonthKey; status: MonthStatus };

export type PieceRate = { name: string; rate: number };

export type PercentBase = "point" | "all";

/** «Процент от своих продаж»: of the sum of the sales, or of the sales minus their purchase cost. */
export type SalesBase = "amount" | "margin";

export type Scheme = {
  id: string;
  /** "2026-12" */
  validFrom: MonthKey;
  monthly: number | null;
  dayRate: number | null;
  percent: number | null;
  percentBase: PercentBase | null;
  percentPointId: string | null;
  percentPointName: string | null;
  percentCategoryId: string | null;
  percentCategoryName: string | null;
  salesPercent: number | null;
  salesBase: SalesBase | null;
  advance: number | null;
  pieces: PieceRate[];
};

/** A coloured chip of «Как платим»: оклад, за выход, процент, сдельно. */
export type SchemeChip = { tone: "monthly" | "day" | "percent" | "sales" | "piece"; text: string };

export type DaySummary = {
  /** Days of the month. */
  days: number;
  /** Days the employee worked for the company (hired, not yet fired). */
  employed: number;
  work: number;
  /** Of the выходы: from cash shifts. */
  shiftWork: number;
  off: number;
  unpaid: number;
  sick: number;
  vacation: number;
};

export type CalcLineKind = "monthly" | "day" | "percent" | "sales" | "bonus" | "fine" | "piece" | "correction";

/** A line of the calculation with its explanation. */
export type CalcLine = {
  key: string;
  kind: CalcLineKind;
  title: string;
  detail: string | null;
  /** Where the figure comes from: the cash shifts, the cash book or the sales. */
  source: "shifts" | "cash" | "sales" | null;
  amount: number;
  /** What the base is made of: «148 чеков в кассе — 241 000». */
  breakdown?: Array<{ label: string; amount: number }>;
  /** A line added by hand (премия, штраф, сдельно, поправка): it can be removed while the month is open. */
  lineId?: string | null;
};

export type PaymentKind = "advance" | "salary";

export type PaymentRow = {
  id: string;
  kind: PaymentKind;
  month: MonthKey;
  amount: number;
  /** yyyy-mm-dd */
  opDate: string;
  operationNumber: number;
  where: string;
  cancelled: boolean;
};

/** One employee in one month. */
export type EmployeeMonth = {
  employeeId: string;
  fullName: string;
  position: string | null;
  pointName: string | null;
  chips: SchemeChip[];
  /** «24 выхода», «28 из 30 дней». */
  tabel: string;
  /** «Н: 2 дня», «Б: 2 дня». */
  tabelNote: string | null;
  days: DaySummary | null;
  lines: CalcLine[];
  accrued: number;
  /** Sum of премии and of штрафы, for the line under «Начислено». */
  bonuses: number;
  fines: number;
  paid: number;
  payments: PaymentRow[];
  /** Left unpaid (or overpaid, below zero) from earlier months. */
  carry: number;
  /** The month the carried debt goes back to. */
  carryFrom: MonthKey | null;
  /** accrued − paid + carry. */
  due: number;
  hasScheme: boolean;
};

export type PayrollRights = { manage: boolean; timesheet: boolean; pay: boolean; close: boolean };

export type PayrollMonthData = {
  month: MonthKey;
  status: MonthStatus;
  tabs: MonthTab[];
  today: string;
  unit: string;
  rows: EmployeeMonth[];
  totals: { accrued: number; paid: number; carry: number; due: number; advances: number };
  /** Working employees without a scheme: they are not in the list. */
  withoutScheme: Array<{ id: string; fullName: string; isOwner: boolean }>;
  closed: { at: string; byName: string } | null;
  /** Why the month cannot be closed now; null — it can. */
  closeBlocked: string | null;
  rights: PayrollRights;
};

export type ShortageRow = {
  shiftId: string;
  day: string;
  pointName: string | null;
  amount: number;
  operationNumber: number;
  /** Deducted already, and in which month. */
  deductedIn: MonthKey | null;
};

/** One month in «Другие месяцы»: `rest` is this month’s own accrued − paid, without debts carried in, so the rows add up. */
export type HistoryRow = { month: MonthKey; status: MonthStatus; accrued: number; paid: number; rest: number };

export type EmployeePayrollData = {
  month: MonthKey;
  status: MonthStatus;
  tabs: MonthTab[];
  today: string;
  unit: string;
  employee: { id: string; fullName: string; position: string | null; pointName: string | null; phone: string | null };
  row: EmployeeMonth;
  scheme: Scheme | null;
  shortages: ShortageRow[];
  history: HistoryRow[];
  /** Where a correction of a closed month goes. */
  firstOpenMonth: MonthKey;
  rights: PayrollRights;
};

export type SchemeFormData = {
  employeeId: string;
  employeeName: string;
  /** The version in force now, or the last one. */
  scheme: Scheme | null;
  /** Months a new version can start with: the first not closed one up to next month. */
  months: MonthKey[];
  defaultMonth: MonthKey;
  points: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
  defaultCategoryId: string | null;
  defaultPointId: string | null;
  /** The employee logs in: without a login there are no own sales. */
  hasLogin: boolean;
  /** Months already closed: «ноябрь закрыт». */
  lastClosed: MonthKey | null;
};

export type SalaryTabData = {
  scheme: Scheme | null;
  /** The version before the current one: «Раньше: …». */
  previous: Scheme | null;
  /** A version that starts later: «С января: …». */
  next: Scheme | null;
  history: HistoryRow[];
  form: SchemeFormData;
  canManage: boolean;
  today: string;
  unit: string;
};

export type SchemeInput = {
  employeeId: string;
  /** "2026-12" */
  validFrom: MonthKey;
  /** As typed; empty — the part is off. */
  monthly: string;
  dayRate: string;
  percent: string;
  percentBase: PercentBase;
  percentPointId: string | null;
  percentCategoryId: string | null;
  /** As typed; empty — the part is off. */
  salesPercent: string;
  salesBase: SalesBase;
  pieces: Array<{ name: string; rate: string }>;
  advance: string;
};

export type LineInput = {
  employeeId: string;
  month: MonthKey;
  kind: "bonus" | "fine" | "piece" | "correction";
  /** As typed, without sign: a fine takes away; a correction has its own sign field. */
  amount?: string;
  /** For a correction: give more (+) or take back (−). */
  negative?: boolean;
  comment?: string;
  pieceName?: string;
  quantity?: string;
  rate?: string;
  /** Deduct the shortage of this cash shift. */
  shiftId?: string | null;
  /** The closed month a correction is for. */
  forMonth?: MonthKey | null;
};

export type PayFormRow = {
  employeeId: string;
  fullName: string;
  /** What is due now in the chosen mode: the rest of the month, or the usual advance. */
  suggested: number;
  due: number;
  /** The grey hint next to the name: what is due, or the usual advance and what of it is already given. */
  note: string;
};

export type PayFormData = {
  today: string;
  unit: string;
  /** The month of «Зарплата за …» and of «Аванс за …». */
  salaryMonth: MonthKey;
  advanceMonth: MonthKey;
  salary: PayFormRow[];
  advance: PayFormRow[];
  options: import("@/modules/money/types").PayOption[];
  defaultPay: import("@/modules/money/types").PayRef | null;
};

export type PayInput = {
  kind: PaymentKind;
  month: MonthKey;
  pay: string;
  opDate: string;
  items: Array<{ employeeId: string; amount: string }>;
};

export type TimesheetCell = {
  date: string;
  /** null — before hiring or after firing. */
  code: DayCode | null;
  /** A выход from a cash shift the employee opened. */
  fromShift: boolean;
  /** Set by hand (over what the shifts say). */
  manual: boolean;
};

export type TimesheetRow = {
  employeeId: string;
  fullName: string;
  position: string | null;
  pointName: string | null;
  cells: TimesheetCell[];
  days: DaySummary;
  hasScheme: boolean;
};

export type TimesheetData = {
  month: MonthKey;
  status: MonthStatus;
  tabs: MonthTab[];
  today: string;
  days: Array<{ date: string; day: number; weekday: string; weekend: boolean }>;
  rows: TimesheetRow[];
  points: Array<{ id: string; name: string }>;
  point: string | null;
  canEdit: boolean;
};

export type PayslipData = {
  companyName: string;
  unit: string;
  month: MonthKey;
  status: MonthStatus;
  employee: { id: string; fullName: string; position: string | null; pointName: string | null; phone: string | null };
  row: EmployeeMonth;
  /** «2, 9, 16 — выходные». */
  tabelNote: string | null;
};

const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const MONTHS_LOWER = MONTHS.map((name) => name.toLowerCase());
const MONTHS_PREP = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

/** "2026-11" → "Ноябрь"; with the year when it is not this year's. */
export function monthName(month: MonthKey, today?: string): string {
  const [year, number] = month.split("-");
  const name = MONTHS[Number(number) - 1] ?? month;
  return today && today.startsWith(year) ? name : `${name} ${year}`;
}

/** "2026-11" → "ноябрь" / "ноябрь 2025". */
export function monthLower(month: MonthKey, today?: string): string {
  const [year, number] = month.split("-");
  const name = MONTHS_LOWER[Number(number) - 1] ?? month;
  return today && today.startsWith(year) ? name : `${name} ${year}`;
}

/** "2026-11" → "в ноябре". */
export function monthIn(month: MonthKey): string {
  return `в ${MONTHS_PREP[Number(month.split("-")[1]) - 1] ?? month}`;
}

/** "2026-11" → "с ноября"; with the year when it is not this year’s (today given). */
export function monthSince(month: MonthKey, today?: string): string {
  const [year, number] = month.split("-");
  const name = MONTHS_GEN[Number(number) - 1] ?? month;
  return today && !today.startsWith(year) ? `с ${name} ${year}` : `с ${name}`;
}

/** "2026-11-01" or "2026-11" → "2026-11". */
export function monthOf(date: string): MonthKey {
  return date.slice(0, 7);
}

export function isMonthKey(value: unknown): value is MonthKey {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** "2026-11" → "2026-12". */
export function nextMonth(month: MonthKey): MonthKey {
  const [year, number] = month.split("-").map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
}

export function previousMonth(month: MonthKey): MonthKey {
  const [year, number] = month.split("-").map(Number);
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

export function daysInMonth(month: MonthKey): number {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

/** «24 выхода», «1 выход», «5 выходов». */
export function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export const PAYMENT_LABELS: Record<PaymentKind, string> = { advance: "Аванс", salary: "Зарплата" };
