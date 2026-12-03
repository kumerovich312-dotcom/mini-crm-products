import { requestAiJson } from "@/lib/ai/openai";
import { formatAmount } from "@/lib/money";
import { html } from "@/lib/telegram";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { categoryFieldIds, listCategories, listCustomFields } from "@/modules/catalog/queries";
import { normalizeSearchText } from "@/modules/catalog/product-search";
import { MAX_VARIANT_AXES, MAX_VARIANTS } from "@/modules/catalog/variant-helpers";
import type { ChatPerson } from "@/modules/telegram/links";
import { has } from "@/server/permissions";

// «Новый товар» in the staff bot: the employee shows a photo and says what it is; the AI fills a draft
// of the card and the receipt, the bot shows it to check. Nothing is saved here: creating the product
// and the draft receipt is the next step, after «Создать».

export type ProductDraft = {
  name: string;
  categoryId: string | null;
  categoryPath: string | null;
  price: number | null;
  /** The purchase price: the price of the receipt lines. */
  cost: number | null;
  /** Characteristics the variants differ by (size, colour), in order. */
  axes: Array<{ fieldId: string; name: string }>;
  /** Options by characteristic id, and how many came. Empty for a product without variants. */
  lines: Array<{ options: Record<string, string>; label: string; quantity: number }>;
  /** How many came, for a product without variants. */
  quantity: number | null;
  /** What the employee should still say or what will not go as said. */
  notes: string[];
  /** What was understood from the voice message, to show on «Исправить». */
  heard: string;
};

type AiDraft = {
  name: string;
  category_id: string;
  price: number | null;
  purchase_price: number | null;
  axes: string[];
  lines: Array<{ values: string[]; quantity: number }>;
  quantity: number | null;
  missing: string[];
};

const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "category_id", "price", "purchase_price", "axes", "lines", "quantity", "missing"],
  properties: {
    name: { type: "string" },
    category_id: { type: "string" },
    price: { type: ["number", "null"] },
    purchase_price: { type: ["number", "null"] },
    axes: { type: "array", items: { type: "string" } },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["values", "quantity"],
        properties: { values: { type: "array", items: { type: "string" } }, quantity: { type: "number" } },
      },
    },
    quantity: { type: ["number", "null"] },
    missing: { type: "array", items: { type: "string" } },
  },
} as const;

const SYSTEM = `Ты помогаешь сотруднику магазина завести новый товар по фото и его словам. Заполни черновик карточки.
Правила:
- name — короткое название, как на ценнике: что это, бренд или модель, для кого. Без цены, размеров и количества.
- category_id — id самой подходящей категории из списка (лучше конечной). Если непонятно — пустая строка.
- price — цена продажи. purchase_price — закупочная цена («закупка», «взяли по», «приход по», «себестоимость»). Числа без валюты; не сказано — null.
- axes — названия характеристик из списка «Варианты», по которым различаются пришедшие экземпляры (размер, цвет). Только если пришло несколько разных размеров или цветов. Иначе пустой список.
- lines — для каждого сочетания значений (в порядке axes) — сколько штук пришло. «По 3 каждого размера» — строка на каждый размер с quantity 3. Значения пиши как в списке значений характеристики, если такое есть.
- quantity — сколько штук пришло, если вариантов нет; иначе null.
- missing — чего не хватает по-русски, коротко: «цена», «закупочная цена», «категория», «сколько пришло».
Ничего не выдумывай: чего нет на фото и в словах — оставь пустым.`;

function cleanNumber(value: unknown, max: number, digits: number): number | null {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const number = typeof value === "number" ? value : Number(String(value ?? "").replace(/\s+/g, "").replace(",", "."));
  if (!Number.isFinite(number) || number < 0 || number >= max) return null;
  const scale = 10 ** digits;
  return Math.round(number * scale) / scale;
}

const same = (a: string, b: string) => normalizeSearchText(a) === normalizeSearchText(b);

/**
 * Reads what the employee said (and the photo) into a draft; `previous` — the draft being corrected.
 * Throws AiRequestError when the AI cannot be reached.
 */
export async function readProductDraft(
  person: ChatPerson,
  input: { said: string; photo: string | null; previous: ProductDraft | null },
): Promise<ProductDraft> {
  const [categories, fields] = await Promise.all([listCategories(person.companyId), listCustomFields(person.companyId)]);
  const tree = flattenCategoryTree(categories.filter((category) => category.is_active));
  const selects = fields.filter((field) => field.field_type === "select");
  const categoryLines = tree.map((row) => `${row.id} — ${row.path.join(" › ")}`).join("\n");
  const fieldLines = selects
    .map((field) => {
      const options = Array.isArray(field.options) ? (field.options as unknown[]).map(String).slice(0, 60).join(", ") : "";
      const where =
        field.category_ids.length === 0
          ? "все категории"
          : field.category_ids.map((id) => tree.find((row) => row.id === id)?.path.join(" › ")).filter(Boolean).join("; ");
      return `${field.name}: ${options || "свои значения"} (категории: ${where})`;
    })
    .join("\n");

  const previous = input.previous
    ? `\n\nТекущий черновик (JSON):\n${JSON.stringify({
        name: input.previous.name,
        category_id: input.previous.categoryId ?? "",
        price: input.previous.price,
        purchase_price: input.previous.cost,
        axes: input.previous.axes.map((axis) => axis.name),
        lines: input.previous.lines.map((line) => ({ values: input.previous!.axes.map((axis) => line.options[axis.fieldId] ?? ""), quantity: line.quantity })),
        quantity: input.previous.quantity,
      })}\nСотрудник поправляет его. Верни весь черновик целиком с исправлениями.`
    : "";

  const answer = await requestAiJson<AiDraft>({
    system: SYSTEM,
    text: `Категории (id — путь):\n${categoryLines || "нет категорий"}\n\nВарианты (характеристика: значения):\n${fieldLines || "нет"}${previous}\n\nСотрудник сказал: «${input.said.slice(0, 2000)}»`,
    image: input.photo,
    schemaName: "product_draft",
    schema: DRAFT_SCHEMA,
    timeoutMs: 60_000,
  });

  const notes: string[] = [];
  const category = tree.find((row) => row.id === answer.category_id) ?? null;
  const applicable = category ? await categoryFieldIds(person.companyId, category.id) : new Set<string>();

  const axes: ProductDraft["axes"] = [];
  const axisSlots: Array<number> = [];
  (answer.axes ?? []).forEach((name, index) => {
    const field = selects.find((item) => same(item.name, name));
    if (!field) {
      notes.push(`Характеристики «${name}» нет в каталоге — варианты по ней не сделать.`);
      return;
    }
    if (category && !applicable.has(field.id)) {
      notes.push(`«${field.name}» не относится к категории «${category.path.join(" › ")}».`);
      return;
    }
    if (axes.some((axis) => axis.fieldId === field.id) || axes.length >= MAX_VARIANT_AXES) return;
    axes.push({ fieldId: field.id, name: field.name });
    axisSlots.push(index);
  });

  const lines: ProductDraft["lines"] = [];
  const newValues = new Map<string, Set<string>>();
  if (axes.length > 0) {
    for (const line of answer.lines ?? []) {
      const options: Record<string, string> = {};
      let complete = true;
      axes.forEach((axis, position) => {
        const raw = String(line.values?.[axisSlots[position]] ?? "").trim().slice(0, 100);
        if (!raw) {
          complete = false;
          return;
        }
        const field = selects.find((item) => item.id === axis.fieldId)!;
        const known = (Array.isArray(field.options) ? (field.options as unknown[]).map(String) : []).find((option) => same(option, raw));
        options[axis.fieldId] = known ?? raw;
        if (!known) newValues.set(axis.name, (newValues.get(axis.name) ?? new Set()).add(raw));
      });
      if (!complete) continue;
      const quantity = cleanNumber(line.quantity, 1e11, 3) ?? 0;
      const label = axes.map((axis) => options[axis.fieldId]).join(" · ");
      const existing = lines.find((item) => item.label === label);
      if (existing) existing.quantity += quantity;
      else lines.push({ options, label, quantity });
      if (lines.length >= MAX_VARIANTS) break;
    }
    if (lines.length === 0) axes.length = 0;
  }
  for (const [name, values] of newValues) {
    const list = [...values].map((value) => `«${value}»`).join(", ");
    notes.push(
      has(person, "catalog.structure")
        ? `${list} — новые значения «${name}», добавятся в список.`
        : `${list} нет в списке «${name}»: новые значения добавляет владелец или администратор.`,
    );
  }

  const quantity = axes.length > 0 ? null : cleanNumber(answer.quantity, 1e11, 3);
  const draft: ProductDraft = {
    name: String(answer.name ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    categoryId: category?.id ?? null,
    categoryPath: category ? category.path.join(" › ") : null,
    price: cleanNumber(answer.price, 1e12, 2),
    cost: cleanNumber(answer.purchase_price, 1e12, 2),
    axes,
    lines,
    quantity,
    notes,
    heard: input.said.slice(0, 500),
  };
  return draft;
}

/** What still blocks «Создать». */
export function draftProblems(draft: ProductDraft): string[] {
  const problems: string[] = [];
  if (!draft.name) problems.push("название");
  if (!draft.categoryId) problems.push("категория");
  if (draft.price === null) problems.push("цена");
  return problems;
}

export function draftTotal(draft: ProductDraft) {
  return draft.axes.length > 0 ? draft.lines.reduce((sum, line) => sum + line.quantity, 0) : (draft.quantity ?? 0);
}

/** «Понял так — проверьте: …» */
export function draftText(draft: ProductDraft, unit: string, receiptPoint: string | null) {
  const total = draftTotal(draft);
  const rows: Array<string | null> = [
    "Понял так — проверьте:",
    `<b>${html(draft.name || "без названия")}</b>`,
    `Категория: ${draft.categoryPath ? html(draft.categoryPath) : "—"}`,
    `Цена ${draft.price === null ? "—" : `${formatAmount(draft.price)} ${html(unit)}`} · закупка ${draft.cost === null ? "—" : formatAmount(draft.cost)}`,
  ];
  if (draft.axes.length > 0) {
    rows.push(
      draft.axes
        .map((axis) => `${html(axis.name)}: ${html([...new Set(draft.lines.map((line) => line.options[axis.fieldId]))].join(", "))}`)
        .join(" · "),
    );
    const quantities = new Set(draft.lines.map((line) => line.quantity));
    rows.push(
      quantities.size === 1
        ? `Пришло: по ${formatAmount(draft.lines[0].quantity)} шт каждого, всего ${formatAmount(total)} шт`
        : `Пришло: ${draft.lines.map((line) => `${html(line.label)} — ${formatAmount(line.quantity)}`).join(", ")} · всего ${formatAmount(total)} шт`,
    );
  } else {
    rows.push(`Пришло: ${draft.quantity === null ? "—" : `${formatAmount(draft.quantity)} шт`}`);
  }
  if (receiptPoint && total > 0) rows.push(`Приёмка черновиком на «${html(receiptPoint)}»`);
  rows.push("Описание и ключевые слова — допишет ИИ, с меткой «проверить»");
  for (const note of draft.notes) rows.push(`⚠️ ${html(note)}`);
  const problems = draftProblems(draft);
  if (problems.length > 0) rows.push(`Не хватает: ${problems.join(", ")}. Скажите или напишите — допишу.`);
  return rows.filter(Boolean).join("\n");
}
