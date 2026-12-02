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
};

// Constraints whose violation the user can cause (unique codes, formats), by constraint name.
const CONSTRAINT_MESSAGES: Record<string, string> = {
  product_variants_company_barcode_key: "Такой штрих-код уже есть у другого товара или варианта.",
  product_variants_barcode_format:
    "Штрих-код: 13 цифр (EAN-13), 8 (EAN-8) или 12 (UPC-A) с верной контрольной цифрой.",
  products_company_id_sku_key: "Такой артикул уже есть у другого товара.",
  products_company_slug_key: "Такой адрес страницы уже у другого товара.",
  product_variants_company_sku_key: "Такой артикул уже есть у другого товара или варианта.",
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
