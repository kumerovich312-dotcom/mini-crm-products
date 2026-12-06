// Money and suppliers: types and labels shared by the server and the screens. Pure data: safe in client components.

/** Where money lies: the cash desk of a point, cashless (card, transfers, e-wallets) or the bank account. */
export type MoneyPlace = "cash" | "cashless" | "bank";

export const PLACE_LABELS: Record<MoneyPlace, string> = {
  cash: "Наличные",
  cashless: "Безналичные",
  bank: "Расчётный счёт",
};

export const PLACE_HINTS: Record<MoneyPlace, string> = {
  cash: "в кассе каждой точки",
  cashless: "карта, переводы, кошельки",
  bank: "банк, оплаты по реквизитам",
};

export type OperationKind = "in" | "out" | "transfer";

export const OPERATION_KIND_LABELS: Record<OperationKind, string> = {
  in: "Приход",
  out: "Расход",
  transfer: "Перевод",
};

/** Categories the system puts itself; nobody chooses them by hand. */
export type SystemCategory =
  | "opening"
  | "cash_surplus"
  | "supplier_refund"
  | "supplier_payment"
  | "cash_shortage"
  | "salary"
  | "sale"
  | "sale_refund";

/** "0042". */
export function operationNumber(number: number): string {
  return String(number).padStart(4, "0");
}

/** A place an operation can go to or come from, as the forms send it: "cash:<point id>", "place:bank". */
export type PlaceRef = `cash:${string}` | "place:cashless" | "place:bank";

/** How a приход or расход was paid, as the forms send it: the cash desk of a point or a method. */
export type PayRef = `cash:${string}` | `method:${string}`;

export type PaymentMethod = {
  id: string;
  name: string;
  place: MoneyPlace;
  incomeOnly: boolean;
  hidden: boolean;
  /** «Безналичная оплата» of the till: always shown, cashless, both ways. */
  forTill: boolean;
  sortOrder: number;
  /** Operations made with it: a used method keeps its place. */
  operations: number;
};

export type MoneyCategory = {
  id: string;
  direction: "in" | "out";
  name: string;
  systemKey: SystemCategory | null;
  hidden: boolean;
  sortOrder: number;
  operations: number;
};

export type ShiftInfo = {
  id: string;
  openedAt: string;
  openedByName: string;
  openingCounted: number;
};

export type LastShift = {
  closedAt: string;
  closedByName: string;
  /** Counted minus expected: below zero — недостача. */
  difference: number;
};

/** The cash desk of a point. A point without a single operation has no account yet (balance 0). */
export type CashDesk = {
  warehouseId: string;
  warehouseName: string;
  archived: boolean;
  accountId: string | null;
  balance: number;
  shiftsEnabled: boolean;
  openShift: ShiftInfo | null;
  lastShift: LastShift | null;
  todayIn: number;
  todayOut: number;
};

export type PlaceSummary = {
  place: Exclude<MoneyPlace, "cash">;
  accountId: string;
  balance: number;
  todayIn: number;
  todayOut: number;
  /** Приход today by method (cashless), most first. */
  todayByMethod: Array<{ name: string; amount: number }>;
};

export type OperationRow = {
  id: string;
  number: number;
  kind: OperationKind;
  amount: number;
  /** yyyy-mm-dd */
  opDate: string;
  createdAt: string;
  place: MoneyPlace;
  /** The point of a cash desk. */
  pointName: string | null;
  toPlace: MoneyPlace | null;
  toPointName: string | null;
  methodName: string | null;
  categoryName: string | null;
  systemKey: SystemCategory | null;
  supplierId: string | null;
  supplierName: string | null;
  counterparty: string | null;
  comment: string | null;
  documentId: string | null;
  /** "ПР-0041". */
  documentLabel: string | null;
  createdByName: string;
  /** This row cancels operation № … */
  reversesNumber: number | null;
  /** Cancelled by operation № … */
  cancelledByNumber: number | null;
};

/** One option of «Способ оплаты». */
export type PayOption = {
  value: PayRef;
  label: string;
  place: MoneyPlace;
  /** Cash desk or place balance, when the user may see it. */
  balance: number | null;
  incomeOnly: boolean;
  /** The cash desk is in a shift-only mode and has no open shift. */
  needsShift: boolean;
};

/** One option of «Откуда» / «Куда» of a transfer. */
export type PlaceOption = {
  value: PlaceRef;
  label: string;
  place: MoneyPlace;
  balance: number;
};

export type CategoryOption = { id: string; name: string; direction: "in" | "out" };

export type OperationInput = {
  kind: OperationKind;
  /** As typed: "3 500", "1250,50". */
  amount: string;
  /** yyyy-mm-dd */
  opDate: string;
  /** Приход and расход. */
  pay?: PayRef | null;
  categoryId?: string | null;
  /** Перевод. */
  from?: PlaceRef | null;
  to?: PlaceRef | null;
  counterparty?: string | null;
  comment?: string | null;
};

/** What the operation dialog needs. */
export type OperationFormData = {
  today: string;
  payOptions: PayOption[];
  placeOptions: PlaceOption[];
  categories: CategoryOption[];
  canTransfer: boolean;
  /** Names for «Кому»: employees. */
  people: string[];
  /** Where a new operation of this user is paid by default: their own point's desk. */
  defaultPay: PayRef | null;
};

export type OperationFilters = {
  kind?: OperationKind | null;
  /** "2026-12". */
  month?: string | null;
  /** A cash desk or a method. */
  pay?: PayRef | null;
  categoryId?: string | null;
  query?: string | null;
};

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

export type ShiftSummary = {
  shiftId: string | null;
  warehouseName: string;
  openedAt: string | null;
  openedByName: string | null;
  /** By the system now: the desk balance. */
  expected: number;
  openingCounted: number;
  cashIn: { count: number; amount: number };
  cashOut: { count: number; amount: number };
  transfersOut: number;
  transfersIn: number;
  /** Card, MKassa… taken at this point during the shift: not in the desk. */
  cashless: Array<{ name: string; amount: number }>;
};

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export type SupplierRow = {
  id: string;
  name: string;
  phone: string | null;
  archived: boolean;
  receipts: number;
  /** yyyy-mm-dd */
  lastReceiptOn: string | null;
  /** Opening debt + received goods. */
  received: number;
  /** Payments + returned goods − money given back. */
  paid: number;
  debt: number;
  /** Debt whose payment date has passed. */
  overdue: number;
  /** The nearest payment date of the debt not yet overdue, and how much is due then. */
  nextDue: { date: string; amount: number } | null;
  /** Days the oldest overdue debt is late. */
  lateDays: number;
};

export type SupplierCard = {
  id: string;
  name: string;
  phone: string | null;
  contact: string | null;
  paymentDays: number | null;
  details: string | null;
  comment: string | null;
  openingDebt: number;
  openingDebtOn: string | null;
  archived: boolean;
  createdAt: string;
};

/** A line of «Расчёты»: goods in, goods back, money out, money back. */
export type SupplierEvent = {
  key: string;
  /** yyyy-mm-dd */
  date: string;
  type: "opening" | "receipt" | "return" | "payment" | "refund";
  label: string;
  /** Receipt or return: its page. */
  documentId: string | null;
  /** Payment or refund: the operation number, and whether it was cancelled. */
  operationNumber: number | null;
  methodName: string | null;
  comment: string | null;
  /** Plus — the debt grew (goods, money back), minus — it fell. */
  change: number;
  debtAfter: number;
  /** Receipt: the payment date and what of it is still unpaid. */
  dueOn: string | null;
  unpaid: number | null;
};

/** What is left to pay, oldest first. */
export type DueItem = {
  documentId: string | null;
  label: string;
  /** yyyy-mm-dd; null — at once. */
  dueOn: string | null;
  amount: number;
  overdue: boolean;
};

export type SupplierInput = {
  id?: string | null;
  name: string;
  phone: string;
  contact: string;
  /** Days, as typed; empty — pay at once. */
  paymentDays: string;
  details: string;
  comment: string;
  /** As typed; empty — none. */
  openingDebt: string;
  openingDebtOn: string;
};

/** What the «Оплата поставщику» dialog needs. */
export type SupplierPayForm = {
  supplierId: string;
  supplierName: string;
  debt: number;
  due: DueItem[];
  payOptions: PayOption[];
  refundOptions: PayOption[];
  today: string;
  /** Opened from a receipt: it and its unpaid part. */
  document: { id: string; label: string; unpaid: number } | null;
};

export type SupplierPayInput = {
  supplierId: string;
  /** pay — we pay; refund — the supplier gave money back. */
  mode: "pay" | "refund";
  amount: string;
  pay: PayRef;
  opDate: string;
  comment?: string | null;
  documentId?: string | null;
};

// ---------------------------------------------------------------------------
// Month report
// ---------------------------------------------------------------------------

export type ReportLine = { key: string; name: string; place?: MoneyPlace; amount: number };

export type MonthReport = {
  /** "2026-12". */
  month: string;
  income: number;
  expense: number;
  transfers: number;
  supplierPayments: number;
  incomeByCategory: ReportLine[];
  expenseByCategory: ReportLine[];
  incomeByMethod: ReportLine[];
  expenseByMethod: ReportLine[];
  incomeByPlace: Record<MoneyPlace, number>;
  expenseByPlace: Record<MoneyPlace, number>;
};

export type ProfitLine = { key: string; name: string; amount: number };

/** What the business earned on what it sold in a month. See modules/money/profit.ts. */
export type ProfitReport = {
  month: string;
  /** Orders and receipts whose goods left a point in the month. */
  sales: number;
  salesCount: number;
  /** Goods brought back in the month, at what they cost in the order. */
  returns: number;
  returnsCount: number;
  /** «Выручка магазина» entered by hand in «Операции», with no receipt or order: its cost is unknown. */
  manualSales: number;
  manualSalesCount: number;
  revenue: number;
  /** Cost of goods sold, less the cost of goods brought back. */
  cost: number;
  gross: number;
  expenses: number;
  expenseLines: ProfitLine[];
  /** Write-offs and counts at cost: plus — lost, minus — found more. */
  losses: number;
  lossLines: ProfitLine[];
  otherIncome: number;
  otherIncomeLines: ProfitLine[];
  profit: number;
  /** Sold lines with no cost: profit on them is overstated by their revenue. */
  noCost: {
    lines: number;
    revenue: number;
    /** The first 50 variants by revenue; `more` — how many are left out. */
    items: Array<{ key: string; name: string; label: string | null; quantity: number; revenue: number }>;
    more: number;
  };
  /** Tills by point; online orders together. */
  byPlace: Array<{ key: string; name: string; note: string; revenue: number; gross: number | null; count: number }>;
  /** Up to 10 products by gross profit. */
  topGoods: Array<{ key: string; name: string; quantity: number; revenue: number; gross: number; noCost: boolean }>;
};

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/** What the user may do with money: the screens show and hide buttons by it. */
export type MoneyRights = {
  /** All places, all operations, the month report. */
  full: boolean;
  /** Any operation: bank, cashless, transfers, opening balances. */
  manage: boolean;
  cancel: boolean;
  settings: boolean;
  suppliers: boolean;
  pay: boolean;
};

export type DebtSummary = {
  total: number;
  overdue: number;
  /** The supplier with the most overdue debt. */
  overdueName: string | null;
  suppliers: number;
};

export type CashPageData = {
  currency: string;
  today: string;
  rights: MoneyRights;
  desks: CashDesk[];
  /** Cashless and the bank account: for those who see all money. */
  places: PlaceSummary[] | null;
  /** All places together: for those who see all money. */
  total: number | null;
  todayIn: number;
  todayOut: number;
  debt: DebtSummary | null;
  recent: OperationRow[];
  form: OperationFormData;
};

export type OperationsPageData = {
  currency: string;
  today: string;
  rights: MoneyRights;
  items: OperationRow[];
  total: number;
  page: number;
  pageSize: number;
  totals: { income: number; expense: number; transfers: number };
  /** As applied: month "all" — the whole time. */
  filters: { kind: OperationKind | null; month: string; pay: PayRef | null; categoryId: string | null; query: string };
  payFilterOptions: Array<{ value: PayRef; label: string; place: MoneyPlace }>;
  categoryOptions: CategoryOption[];
  months: string[];
  form: OperationFormData;
};

export type ReportPageData = {
  currency: string;
  today: string;
  months: string[];
  report: MonthReport;
  profit: ProfitReport;
  debt: number | null;
};

export type DeskSetting = {
  warehouseId: string;
  warehouseName: string;
  archived: boolean;
  shiftsEnabled: boolean;
  shiftOpen: boolean;
  balance: number;
};

export type MoneySettingsData = {
  methods: PaymentMethod[];
  categories: MoneyCategory[];
  desks: DeskSetting[];
  balances: Record<MoneyPlace, number>;
};

export type MethodInput = { id?: string | null; name: string; place: Exclude<MoneyPlace, "cash">; incomeOnly: boolean };
export type CategoryInput = { id?: string | null; name: string; direction: "in" | "out" };

export type OpeningInput = { place: PlaceRef; amount: string; opDate: string };

export type ShiftInput = { warehouseId: string; counted: string; comment?: string | null };

export type SupplierRights = { manage: boolean; pay: boolean; seeMoney: boolean };

export type SuppliersPageData = {
  currency: string;
  today: string;
  rights: SupplierRights;
  rows: SupplierRow[];
};

export type SupplierDocumentRow = {
  id: string;
  /** "ПР-0041". */
  label: string;
  kind: "receipt" | "supplier_return";
  status: "draft" | "posted" | "cancelled";
  docDate: string;
  warehouseName: string;
  amount: number | null;
  supplierDoc: string | null;
};

export type SupplierCardData = {
  currency: string;
  today: string;
  rights: SupplierRights;
  supplier: SupplierCard;
  summary: SupplierRow;
  events: SupplierEvent[];
  due: DueItem[];
  documents: SupplierDocumentRow[];
};
