// Category tree helpers shared by server actions and pages. Pure functions, no database access.
// The database enforces the same rules (migration 0004): no loops, at most three levels.

export const MAX_CATEGORY_DEPTH = 3;

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Category filter value of the products list for products without a category. */
export const NO_CATEGORY = "none";

type TreeNode = { id: string; parent_id: string | null; name: string; sort_order: number };

export type CategoryTreeRow<T> = T & {
  /** 0 for a top-level category. */
  depth: number;
  /** Names from the top level down to this category. */
  path: string[];
  childCount: number;
};

function childrenByParent<T extends TreeNode>(categories: T[]) {
  const ids = new Set(categories.map((category) => category.id));
  const children = new Map<string | null, T[]>();
  for (const category of categories) {
    const parent = category.parent_id && ids.has(category.parent_id) ? category.parent_id : null;
    const list = children.get(parent) ?? [];
    list.push(category);
    children.set(parent, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ru"));
  }
  return children;
}

/** Depth-first order: every category is followed by its subcategories; siblings by order, then name. */
export function flattenCategoryTree<T extends TreeNode>(categories: T[]): CategoryTreeRow<T>[] {
  const children = childrenByParent(categories);
  const rows: CategoryTreeRow<T>[] = [];
  const seen = new Set<string>();

  const walk = (parent: string | null, depth: number, path: string[]) => {
    for (const category of children.get(parent) ?? []) {
      if (seen.has(category.id)) continue;
      seen.add(category.id);
      const ownPath = [...path, category.name];
      rows.push({ ...category, depth, path: ownPath, childCount: children.get(category.id)?.length ?? 0 });
      walk(category.id, depth + 1, ownPath);
    }
  };
  walk(null, 0, []);

  // Rows the walk could not reach (only possible with broken data) still show up at the top level.
  for (const category of categories) {
    if (!seen.has(category.id)) rows.push({ ...category, depth: 0, path: [category.name], childCount: 0 });
  }
  return rows;
}

/** First free three-digit code after the largest one in use, or the first gap; "" when all are taken. */
export function nextFreeCategoryCode(codes: string[]) {
  const used = new Set(codes.map(Number));
  const max = Math.max(0, ...used);
  for (let code = max + 1; code <= 999; code += 1) if (!used.has(code)) return String(code).padStart(3, "0");
  for (let code = 1; code <= 999; code += 1) if (!used.has(code)) return String(code).padStart(3, "0");
  return "";
}

/** "Обувь › Женская › Кроссовки". */
export function categoryPathLabel(row: { path: string[] }) {
  return row.path.join(" › ");
}

/** Options for a category <select>: tree order, each level indented. */
export function categorySelectOptions<T extends TreeNode>(categories: T[]) {
  return flattenCategoryTree(categories).map((row) => ({
    id: row.id,
    label: `${"— ".repeat(row.depth)}${row.name}`,
    path: categoryPathLabel(row),
  }));
}

/** The category itself and every category below it. */
export function categoryWithDescendants(categories: TreeNode[], id: string): Set<string> {
  const children = childrenByParent(categories);
  const result = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (result.has(current)) continue;
    result.add(current);
    for (const child of children.get(current) ?? []) stack.push(child.id);
  }
  return result;
}

/** Level of the category: 1 for a top-level one. */
export function categoryDepth(categories: TreeNode[], id: string): number {
  const byId = new Map(categories.map((category) => [category.id, category]));
  let depth = 0;
  let current = byId.get(id);
  while (current && depth <= MAX_CATEGORY_DEPTH + 1) {
    depth += 1;
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return depth;
}

/** Levels in the branch that starts at the category: 1 when it has no subcategories. */
export function branchHeight(categories: TreeNode[], id: string): number {
  const children = childrenByParent(categories);
  const height = (current: string, guard: number): number => {
    const list = children.get(current) ?? [];
    if (list.length === 0 || guard > MAX_CATEGORY_DEPTH + 1) return 1;
    return 1 + Math.max(...list.map((child) => height(child.id, guard + 1)));
  };
  return height(id, 0);
}

const MULTI_LETTER: Array<[string, string]> = [
  ["щ", "shch"],
  ["ж", "zh"],
  ["ч", "ch"],
  ["ш", "sh"],
  ["ю", "yu"],
  ["я", "ya"],
  ["х", "kh"],
  ["ц", "ts"],
  ["ё", "yo"],
  ["ң", "ng"],
];
const SINGLE_FROM = "абвгдезийклмнопрстуфыэөү";
const SINGLE_TO = "abvgdeziyklmnoprstufyeou";

/** Latin page address from a Russian or Kyrgyz name, same rules as catalog_slugify() in the database. */
export function slugify(value: string): string {
  let text = value.toLowerCase();
  for (const [from, to] of MULTI_LETTER) text = text.split(from).join(to);
  text = Array.from(text)
    .map((char) => {
      const index = SINGLE_FROM.indexOf(char);
      if (index >= 0) return SINGLE_TO[index];
      return char === "ъ" || char === "ь" ? "" : char;
    })
    .join("");
  return text
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

/** The category and its parents, up to the top level. */
export function categoryWithAncestors(categories: Array<{ id: string; parent_id: string | null }>, id: string | null) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const chain = new Set<string>();
  let current = id ? byId.get(id) : undefined;
  while (current && !chain.has(current.id)) {
    chain.add(current.id);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return chain;
}

/**
 * Whether a characteristic applies to products of a category: one without categories applies to all,
 * one with categories to those and their subcategories. Same rule as catalog_category_field_ids().
 */
export function fieldAppliesToCategory(
  field: { category_ids: string[] },
  categoryId: string | null,
  categories: Array<{ id: string; parent_id: string | null }>,
) {
  if (field.category_ids.length === 0) return true;
  const chain = categoryWithAncestors(categories, categoryId);
  return field.category_ids.some((id) => chain.has(id));
}

/** "Как ещё ищут" of a category: limits of the database check (migration 0012). */
export const MAX_CATEGORY_SEARCH_WORDS = 30;
export const MAX_CATEGORY_SEARCH_WORD_LENGTH = 60;

/**
 * Search words of a category as saved: lower case, single spaces, no repeats.
 * Phrases are fine ("кеды для бега"). `error` is a message for the user when something doesn't fit.
 */
export function normalizeCategorySearchWords(raw: unknown[]): { words: string[]; error: string | null } {
  const words: string[] = [];
  for (const item of raw) {
    const word = String(item ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!word || words.includes(word)) continue;
    if (word.length > MAX_CATEGORY_SEARCH_WORD_LENGTH) {
      return { words, error: `«${word.slice(0, 20)}…» — не длиннее ${MAX_CATEGORY_SEARCH_WORD_LENGTH} знаков.` };
    }
    words.push(word);
  }
  if (words.length > MAX_CATEGORY_SEARCH_WORDS) {
    return { words, error: `Не больше ${MAX_CATEGORY_SEARCH_WORDS} слов у одной категории.` };
  }
  return { words, error: null };
}
