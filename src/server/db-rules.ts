// Messages for rules the database enforces itself with `raise exception ... message = '<rule>'`
// (see postgres/migrations). The server code checks the same things first with clearer wording;
// these are for the cases that only the database catches (concurrent changes, direct writes).

const RULE_MESSAGES: Record<string, string> = {
  category_tree_loop: "Категорию нельзя вложить в саму себя или в свою подкатегорию.",
  category_tree_depth: "Категорий может быть не больше трёх уровней.",
  sku_taken: "Такой артикул уже есть у другого товара или варианта.",
  product_has_variants: "У товара есть варианты: остаток меняется у каждого варианта отдельно.",
  product_without_variants: "У товара должен остаться хотя бы один вариант.",
  product_variants_mixed: "Варианты товара должны различаться по одним и тем же характеристикам.",
  product_variant_axes_differ: "Варианты товара должны различаться по одним и тем же характеристикам.",
  product_too_many_variants: "У одного товара может быть не больше 500 вариантов.",
  custom_field_is_variant_axis:
    "Характеристика используется в вариантах товаров: её нельзя удалить или поменять ей тип.",
  stock_via_documents: "Остаток меняется только складским документом: приёмкой, оприходованием, списанием или инвентаризацией.",
  stock_not_enough: "На точке не хватает товара: остаток не может уйти в минус.",
  stock_document_locked: "Документ уже проведён или отменён — его нельзя менять или удалять.",
  stock_document_not_draft: "Документ уже проведён или отменён.",
  stock_document_not_posted: "Отменить можно только проведённый документ.",
  stock_document_not_found: "Документ не найден.",
  stock_document_empty: "В документе нет ни одной строки с количеством.",
  stock_writeoff_reason: "Укажите причину списания.",
  stock_service_line: "В документе есть услуга: у услуг нет остатка — их не приходуют, не списывают и не пересчитывают.",
  service_has_variants: "У услуги нет вариантов. Сначала уберите варианты у товара.",
  service_has_stock: "У товара есть остаток или резерв — услугой он стать не может. Спишите остаток документом.",
  service_in_draft: "Товар стоит в черновике складского документа — уберите его оттуда: услуги на склад не приходуют.",
  warehouse_archived: "Точка в архиве. Сначала верните её из архива.",
  money_not_enough: "Не хватает денег: остаток не может уйти в минус.",
  money_via_operations: "Остаток денег меняется только операцией: приходом, расходом или переводом.",
  money_operation_locked: "Операцию нельзя изменить или удалить — только отменить обратной строкой.",
  money_reversal_mismatch: "Строка отмены должна повторять отменяемую операцию.",
  money_method_place: "Способ оплаты ведёт в другое место: наличные — в кассу точки, карта и переводы — в безналичные, банковский перевод — на расчётный счёт.",
  money_method_income_only: "Этот способ оплаты — только для прихода.",
  money_category_direction: "Статья прихода не подходит для расхода, и наоборот.",
  money_supplier_required: "Для оплаты поставщику выберите поставщика.",
  payment_method_used: "Способом уже платили — куда ложатся деньги, у него не меняется.",
  cash_shift_locked: "Закрытая смена не меняется.",
  money_employee_required: "Для выплаты зарплаты выберите сотрудника.",
  payroll_month_closed: "Месяц закрыт: его табель, премии, штрафы и схемы оплаты не меняются. Поправку внесите в следующий месяц.",
  payroll_month_order: "Месяцы закрываются по порядку: более поздний месяц уже закрыт.",
  payroll_payment_locked: "Выплату нельзя изменить — только отменить её операцию в деньгах.",
  customer_retail_locked: "«Розничный покупатель» — системная карточка: её не меняют и не удаляют.",
  order_locked: "Заказ уже выдан, завершён или отменён — его товары и суммы не меняются.",
  money_order_required: "Возврат денег покупателю делается из заказа или чека.",
  money_order_category: "Оплата заказа идёт только по статье продаж.",
};

// Constraints whose violation the user can cause (unique codes, formats), by constraint name.
const CONSTRAINT_MESSAGES: Record<string, string> = {
  product_variants_company_barcode_key: "Такой штрих-код уже есть у другого товара или варианта.",
  product_variants_barcode_format:
    "Штрих-код: 13 цифр (EAN-13), 8 (EAN-8) или 12 (UPC-A) с верной контрольной цифрой.",
  products_company_id_sku_key: "Такой артикул уже есть у другого товара.",
  products_company_slug_key: "Такой адрес страницы уже у другого товара.",
  product_variants_company_sku_key: "Такой артикул уже есть у другого товара или варианта.",
  stock_document_lines_variant_fk:
    "Товар или вариант есть в складских документах — удалить его нельзя. Скройте товар или выключите вариант.",
  stock_movements_variant_fk:
    "Товар или вариант уже был на складе — удалить его нельзя. Скройте товар или выключите вариант.",
  stock_document_lines_variant_key: "Этот товар уже есть в документе.",
  warehouses_company_name_key: "Точка с таким названием уже есть (возможно, в архиве).",
  stock_documents_warehouse_fk: "По этой точке есть документы — её нельзя удалить, только убрать в архив.",
  stock_documents_to_warehouse_fk: "По этой точке есть документы — её нельзя удалить, только убрать в архив.",
  stock_movements_warehouse_fk: "По этой точке были движения — её нельзя удалить, только убрать в архив.",
  stock_balances_warehouse_fk: "По этой точке были движения — её нельзя удалить, только убрать в архив.",
  employees_company_phone_key: "Сотрудник с таким телефоном уже есть (возможно, среди уволенных).",
  users_phone_key: "Этот номер уже используется для входа другим пользователем.",
  employees_fired_after_hired: "Дата увольнения раньше даты приёма.",
  employees_own_point_needs_point: "Чтобы работать только на своей точке, выберите точку.",
  staff_invites_open_key: "Ссылку только что дали. Обновите страницу.",
  suppliers_company_name_key: "Поставщик с таким названием уже есть (возможно, в архиве).",
  payment_methods_company_name_key: "Способ оплаты с таким названием уже есть (возможно, скрытый).",
  money_categories_company_name_key: "Статья с таким названием уже есть (возможно, скрытая).",
  cash_shifts_open_key: "Смена на этой кассе уже открыта. Обновите страницу.",
  money_operations_reverses_key: "Операция уже отменена.",
  money_operations_category_fk: "По статье есть операции — её можно только скрыть.",
  money_operations_method_fk: "Способом уже платили — его можно только скрыть.",
  money_accounts_warehouse_fk: "У точки есть касса с операциями — её нельзя удалить, только убрать в архив.",
  stock_documents_supplier_fk: "Поставщик не найден.",
  salary_schemes_employee_month_key: "С этого месяца у сотрудника уже есть схема оплаты. Обновите страницу.",
  salary_scheme_pieces_name_key: "Сдельные работы не должны повторяться по названию.",
  payroll_lines_shift_key: "Недостачу этой смены уже удержали.",
  payroll_periods_pkey: "Месяц уже закрыт. Обновите страницу.",
  customers_company_phone_key: "Клиент с таким телефоном уже есть.",
  pos_registers_company_code_key: "Касса с таким кодом уже есть — у каждой кассы свой код чеков.",
  pos_registers_code_check: "Код кассы — 1–4 заглавные буквы или цифры, первая — буква: Т1, О1, К.",
  pos_devices_register_active_key: "К этой кассе уже привязано другое устройство. Сначала отвяжите его.",
  order_items_variant_fk: "Товар есть в заказах — удалить его нельзя. Скройте товар.",
  orders_customer_fk: "Клиент не найден.",
  orders_warehouse_fk: "Точка не найдена.",
  orders_register_fk: "По кассе есть чеки — её можно только убрать в архив.",
  pos_registers_warehouse_fk: "У точки есть кассы — сначала уберите их в архив.",
};

/** The Russian message for a database rule violation, or null for any other error. */
export function databaseRuleMessage(error: unknown): string | null {
  const { message, constraint } = (error ?? {}) as { message?: unknown; constraint?: unknown };
  if (typeof message === "string" && Object.prototype.hasOwnProperty.call(RULE_MESSAGES, message)) {
    return RULE_MESSAGES[message];
  }
  if (typeof constraint === "string" && Object.prototype.hasOwnProperty.call(CONSTRAINT_MESSAGES, constraint)) {
    return CONSTRAINT_MESSAGES[constraint];
  }
  return null;
}
