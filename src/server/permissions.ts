// Roles and what each of them may do by default. Pure data: safe to import from client components.
// A company can change the ticks for its roles (role_permission_overrides, «Настройки → Роли и права»);
// the rights in effect come from loadPermissions() in server/rights.ts, and requirePermission()
// is what actually protects.

export const ROLES = ["owner", "admin", "manager", "seller", "storekeeper", "cashier", "accountant", "hr"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Владелец",
  admin: "Администратор",
  manager: "Менеджер продаж",
  seller: "Продавец",
  storekeeper: "Кладовщик",
  cashier: "Кассир",
  accountant: "Бухгалтер",
  hr: "HR",
};

/** Roles whose rights a company may change. The owner always has every right. */
export const EDITABLE_ROLES = ROLES.filter((role) => role !== "owner");

/**
 * Permission → roles that have it by default. Reading the catalog is open to every role.
 * New modules add their own keys here (orders.*, finance.*, payroll.*) and to PERMISSION_INFO.
 */
const DEFAULTS = {
  /** Create and edit products, their photos/videos and field values. */
  "catalog.edit": ["owner", "admin", "manager", "storekeeper"],
  /** Delete products. */
  "catalog.delete": ["owner", "admin"],
  /** Change the price of many products at once (+10%, −200 сом). One product's price is catalog.edit. */
  "catalog.bulk_price": ["owner", "admin"],
  /** Categories and custom fields. */
  "catalog.structure": ["owner", "admin"],
  /** Bulk import from Excel/CSV. */
  "catalog.import": ["owner", "admin"],
  /** Description drafts from AI in the product card (paid OpenAI requests). */
  "catalog.ai": ["owner", "admin", "manager", "storekeeper"],
  /** «Описания с ИИ» for many products: saved at once with the «ИИ · проверить» mark (paid requests). */
  "catalog.ai_bulk": ["owner", "admin", "manager"],
  /** Label templates: size and what is printed. Printing labels is open to every role. */
  "labels.manage": ["owner", "admin", "manager", "storekeeper"],
  /** Stock by point: «Остатки», documents list, stock in the product card. */
  "stock.view": ["owner", "admin", "manager", "seller", "storekeeper", "cashier", "accountant"],
  /** Purchase prices, average cost and sums of stock and documents. */
  "stock.cost": ["owner", "admin", "accountant"],
  /** Create and edit drafts: receipt, posting, write-off, transfer, count, returns. */
  "stock.draft": ["owner", "admin", "seller", "storekeeper"],
  /** Post a document: the stock changes. */
  "stock.post": ["owner", "admin", "storekeeper"],
  /** Cancel a posted document (reverse movements). */
  "stock.cancel": ["owner", "admin"],
  /** «Поправить остаток» in the product card: a count posted at once. */
  "stock.adjust": ["owner", "admin"],
  /** The «Мин.» column: at or below it the goods are «мало». */
  "stock.min": ["owner", "admin", "storekeeper"],
  /** Warehouses and points: add, rename, order, archive. */
  "stock.warehouses": ["owner", "admin"],
  /** «Сотрудники»: the list and the cards. */
  "staff.view": ["owner", "admin", "hr", "accountant"],
  /** Add employees, change their cards, own point, fire and take back. */
  "staff.manage": ["owner", "admin", "hr"],
  /** Access to the system: invite links, roles, close access. Only the owner gives the admin role. */
  "staff.access": ["owner", "admin"],
  /** «Telegram» in the employee card: the link for the staff bot, notifications, «Отключить». */
  "staff.telegram": ["owner", "admin"],
  /** «Зарплата»: the month, each employee’s calculation, payslips. */
  "payroll.view": ["owner", "admin", "accountant", "hr"],
  /** «Табель»: выходы, выходные, больничные, отпуска. */
  "payroll.timesheet": ["owner", "admin", "hr"],
  /** How each employee is paid, премии, штрафы, сдельно. */
  "payroll.manage": ["owner", "admin", "accountant", "hr"],
  /** Pay salary and advances: a «расход» from a cash desk or an account. */
  "payroll.pay": ["owner", "admin", "accountant"],
  /** Close the month: its calculation does not change any more. */
  "payroll.close": ["owner", "accountant"],
  /** «Касса» of every place, all operations, «Итоги месяца». */
  "money.view": ["owner", "admin", "accountant"],
  /** Any приход, расход and перевод: bank, cashless, between places, opening balances. */
  "money.manage": ["owner", "admin", "accountant"],
  /** Work at a cash desk: приход and расход at the point, card and MKassa sales, open and close the shift. */
  "money.cash": ["owner", "admin", "accountant", "seller", "cashier"],
  /** Cancel an operation (a reverse one is written). */
  "money.cancel": ["owner", "admin", "accountant"],
  /** Categories, payment methods, shifts at the cash desks. */
  "money.settings": ["owner", "admin"],
  /** Suppliers and what we owe them. */
  "suppliers.view": ["owner", "admin", "accountant"],
  /** Add and change suppliers, their terms and opening debt. */
  "suppliers.manage": ["owner", "admin", "accountant"],
  /** Pay a supplier, record money a supplier gave back. */
  "suppliers.pay": ["owner", "admin", "accountant"],
  /** «Заказы»: the board, the list and the order cards. */
  "orders.view": ["owner", "admin", "manager", "storekeeper", "accountant"],
  /** Create and change online orders, confirm, cancel, comment. */
  "orders.manage": ["owner", "admin", "manager"],
  /** Mark an order packed, sent, handed over: the goods leave the point. */
  "orders.ship": ["owner", "admin", "manager", "storekeeper"],
  /** Take a payment for an order (prepayment, the rest). */
  "orders.pay": ["owner", "admin", "manager", "accountant"],
  /** «Клиенты»: the list and the cards. */
  "customers.view": ["owner", "admin", "manager", "seller", "cashier", "accountant"],
  /** Change customer cards, tasks and notes. */
  "customers.manage": ["owner", "admin", "manager"],
  /** Work at the till («Касса» app): sell, open and close the shift. */
  "pos.sell": ["owner", "admin", "seller", "cashier"],
  /** Take goods back at the till and give the money back. */
  "pos.return": ["owner", "admin", "seller", "cashier"],
  /** A discount above 15% at the till. */
  "pos.discount": ["owner", "admin"],
  /** Tills: add, rename, bind a computer or tablet, unbind. */
  "pos.registers": ["owner", "admin"],
  /** «Продажи магазинов»: the receipts of every till. */
  "sales.view": ["owner", "admin", "accountant"],
  /** Company settings, Telegram connection, API access. */
  "settings.manage": ["owner", "admin"],
  /** Read the action log. */
  "audit.view": ["owner", "admin"],
  /** «Роли и права»: change what each role may do. Only the owner, cannot be given to others. */
  "roles.manage": ["owner"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof DEFAULTS;
export const PERMISSIONS = Object.keys(DEFAULTS) as Permission[];

export type PermissionGroup = "catalog" | "stock" | "sales" | "staff" | "money" | "general";

export const PERMISSION_GROUPS: Array<{ id: PermissionGroup; label: string }> = [
  { id: "catalog", label: "Каталог" },
  { id: "stock", label: "Склад" },
  { id: "sales", label: "Продажи" },
  { id: "staff", label: "Сотрудники" },
  { id: "money", label: "Деньги" },
  { id: "general", label: "Общее" },
];

/** What the «Роли и права» screen shows for each permission. */
export const PERMISSION_INFO: Record<
  Permission,
  { group: PermissionGroup; section: string; label: string; hint: string; ownerOnly?: true }
> = {
  "catalog.edit": { group: "catalog", section: "Товары", label: "Создавать и править товары", hint: "карточка, фото, цены одного товара, характеристики" },
  "catalog.delete": { group: "catalog", section: "Товары", label: "Удалять товары", hint: "товар со складскими движениями удалить нельзя" },
  "catalog.bulk_price": { group: "catalog", section: "Товары", label: "Менять цены массово", hint: "+10%, −200 сом, новая цена для выбранных" },
  "catalog.ai": { group: "catalog", section: "Товары", label: "Описание с ИИ", hint: "черновик описания в карточке (платные запросы)" },
  "catalog.ai_bulk": {
    group: "catalog",
    section: "Товары",
    label: "Описания с ИИ для многих товаров",
    hint: "сохраняются сразу, с меткой «ИИ · проверить» (платные запросы)",
  },
  "catalog.import": { group: "catalog", section: "Настройка каталога", label: "Импорт из Excel и CSV", hint: "товары, цены и остатки из файла, фото архивом" },
  "catalog.structure": { group: "catalog", section: "Настройка каталога", label: "Категории и характеристики", hint: "дерево категорий, поля, синонимы поиска" },
  "labels.manage": { group: "catalog", section: "Настройка каталога", label: "Шаблоны этикеток", hint: "размер и что печатается; печатать могут все" },
  "stock.view": { group: "stock", section: "Остатки", label: "Смотреть остатки", hint: "по всем точкам и вариантам" },
  "stock.cost": { group: "stock", section: "Остатки", label: "Видеть себестоимость и суммы", hint: "закупочные цены, сумма склада, суммы в документах" },
  "stock.min": { group: "stock", section: "Остатки", label: "Задавать минимальный остаток", hint: "колонка «Мин.»: на минимуме и ниже — «мало»" },
  "stock.draft": { group: "stock", section: "Документы", label: "Создавать черновики", hint: "приёмка, перемещение, списание, инвентаризация" },
  "stock.post": { group: "stock", section: "Документы", label: "Проводить документы", hint: "после проведения меняется остаток" },
  "stock.cancel": { group: "stock", section: "Документы", label: "Отменять проведённые", hint: "обратными движениями, история остаётся" },
  "stock.adjust": { group: "stock", section: "Документы", label: "Поправить остаток в карточке", hint: "сам создаёт и проводит корректировку" },
  "stock.warehouses": { group: "stock", section: "Настройка", label: "Склады и точки", hint: "добавить, переименовать, порядок, в архив" },
  "staff.view": { group: "staff", section: "Сотрудники", label: "Смотреть сотрудников", hint: "список, карточки, телефоны, история" },
  "staff.manage": { group: "staff", section: "Сотрудники", label: "Добавлять и править сотрудников", hint: "карточка, своя точка, увольнение" },
  "staff.telegram": {
    group: "staff",
    section: "Сотрудники",
    label: "Подключать Telegram-бот",
    hint: "ссылка для бота сотрудников, уведомления, отключение; бот работает по правам роли сотрудника",
  },
  "staff.access": { group: "staff", section: "Сотрудники", label: "Давать доступ в систему", hint: "ссылки для пароля, роли, закрыть доступ; администратора назначает только владелец" },
  "payroll.view": { group: "staff", section: "Зарплата", label: "Смотреть зарплату", hint: "начислено, выплачено, долги, расчётные листки" },
  "payroll.timesheet": { group: "staff", section: "Зарплата", label: "Вести табель", hint: "выходы, выходные, больничные и отпуска" },
  "payroll.manage": { group: "staff", section: "Зарплата", label: "Схемы оплаты, премии и штрафы", hint: "оклад, за выход, процент, сдельно; удержание недостачи" },
  "payroll.pay": { group: "staff", section: "Зарплата", label: "Выплачивать зарплату", hint: "зарплата и авансы из кассы или со счёта" },
  "payroll.close": { group: "staff", section: "Зарплата", label: "Закрывать месяц", hint: "после закрытия расчёт месяца не меняется" },
  "money.view": { group: "money", section: "Касса", label: "Видеть все деньги", hint: "наличные, безналичные, расчётный счёт, все операции, итоги месяца" },
  "money.cash": { group: "money", section: "Касса", label: "Работать на кассе", hint: "приход и расход на своей точке, оплаты картой и MKassa, смена" },
  "money.manage": { group: "money", section: "Касса", label: "Любые операции и переводы", hint: "расчётный счёт, безналичные, переводы между местами, начальные остатки" },
  "money.cancel": { group: "money", section: "Касса", label: "Отменять операции", hint: "обратной строкой, история остаётся" },
  "money.settings": { group: "money", section: "Касса", label: "Статьи, способы оплаты, смены", hint: "свои статьи и способы, смены на кассах точек" },
  "suppliers.view": { group: "money", section: "Поставщики", label: "Смотреть поставщиков и долги", hint: "сколько должны, сроки оплаты, история расчётов" },
  "suppliers.manage": { group: "money", section: "Поставщики", label: "Добавлять и править поставщиков", hint: "контакты, отсрочка, начальный долг" },
  "suppliers.pay": { group: "money", section: "Поставщики", label: "Оплачивать поставщикам", hint: "оплата из кассы или со счёта, возврат денег от поставщика" },
  "pos.sell": { group: "sales", section: "Касса", label: "Работать в кассе", hint: "продажи в магазине, смена кассы; в CRM продавать нельзя" },
  "pos.return": { group: "sales", section: "Касса", label: "Возвраты в кассе", hint: "принять товар и вернуть деньги по чеку" },
  "pos.discount": { group: "sales", section: "Касса", label: "Большие скидки", hint: "скидка больше 15% в кассе" },
  "pos.registers": { group: "sales", section: "Касса", label: "Кассы и устройства", hint: "добавить кассу, привязать компьютер или планшет" },
  "sales.view": { group: "sales", section: "Касса", label: "Продажи магазинов", hint: "чеки всех касс, кто продал и как оплатили" },
  "orders.view": { group: "sales", section: "Заказы", label: "Смотреть заказы", hint: "доска, список и карточки заказов" },
  "orders.manage": { group: "sales", section: "Заказы", label: "Создавать и вести заказы", hint: "онлайн-заказы, подтверждение, отмена, комментарии" },
  "orders.ship": { group: "sales", section: "Заказы", label: "Собирать и выдавать", hint: "«Собран», «Отправлен», «Выдан» — товар уходит с точки" },
  "orders.pay": { group: "sales", section: "Заказы", label: "Принимать оплату заказов", hint: "предоплата и остаток — в кассу точки или на безнал" },
  "customers.view": { group: "sales", section: "Клиенты", label: "Смотреть клиентов", hint: "карточки, покупки, долги" },
  "customers.manage": { group: "sales", section: "Клиенты", label: "Вести клиентов", hint: "контакты, задачи, заметки, VIP" },
  "settings.manage": { group: "general", section: "Компания", label: "Настройки компании", hint: "реквизиты, артикулы, Telegram, доступ к API" },
  "audit.view": { group: "general", section: "Компания", label: "Журнал действий", hint: "кто, когда и что менял" },
  "roles.manage": { group: "general", section: "Компания", label: "Роли и права", hint: "только владелец, передать нельзя", ownerOnly: true },
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DEFAULTS, value);
}

/** Whether the role has the permission when the company changed nothing. */
export function allowedByDefault(role: Role, permission: Permission): boolean {
  return (DEFAULTS[permission] as readonly Role[]).includes(role);
}

/** The rights in effect: the defaults with the company's changes on top. The owner has all. */
export function resolvePermissions(
  role: Role,
  overrides: ReadonlyArray<{ permission: string; allowed: boolean }>,
): Permission[] {
  if (role === "owner") return [...PERMISSIONS];
  const changed = new Map<string, boolean>();
  for (const row of overrides) changed.set(row.permission, row.allowed);
  return PERMISSIONS.filter((permission) => {
    if (PERMISSION_INFO[permission].ownerOnly) return false;
    return changed.get(permission) ?? allowedByDefault(role, permission);
  });
}

/** Whether the rights in effect (from requireCompany() or ShellInfo) include the permission. */
export function has(rights: { permissions: readonly Permission[] } | null | undefined, permission: Permission): boolean {
  return !!rights && rights.permissions.includes(permission);
}
