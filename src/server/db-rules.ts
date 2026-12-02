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

/** The Russian message for a database rule violation, or null for any other error. */
export function databaseRuleMessage(error: unknown): string | null {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return null;
  return Object.prototype.hasOwnProperty.call(RULE_MESSAGES, message) ? RULE_MESSAGES[message] : null;
}
