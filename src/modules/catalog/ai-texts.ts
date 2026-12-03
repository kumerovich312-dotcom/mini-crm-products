import { requestAiJson } from "@/lib/ai/openai";
import {
  AI_ASK_MARK,
  AI_MAX_KEYWORDS,
  AI_TONES,
  type AiDescriptionDraft,
  type AiDescriptionPart,
} from "@/modules/catalog/ai-description";
import { MAX_DESCRIPTION_LENGTH, MAX_SHORT_DESCRIPTION_LENGTH } from "@/modules/catalog/rich-text";

// Product texts from the AI: the prompt, the request and the cleaning of the answer. Shared by
// "Написать с ИИ" in the card (a draft the seller checks) and «Описания с ИИ» for many products
// (saved at once with the «ИИ · проверить» mark). No "use server": server code only.

const SEO_TITLE_LIMIT = 120;
const SEO_DESCRIPTION_LIMIT = 300;

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    short_description: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    keywords: { type: ["array", "null"], items: { type: "string" } },
    seo_title: { type: ["string", "null"] },
    seo_description: { type: ["string", "null"] },
    seen_on_photo: { type: "array", items: { type: "string" } },
  },
  required: ["short_description", "description", "keywords", "seo_title", "seo_description", "seen_on_photo"],
};

type Answer = {
  short_description: string | null;
  description: string | null;
  keywords: string[] | null;
  seo_title: string | null;
  seo_description: string | null;
  seen_on_photo: string[];
};

export type ProductTextsInput = {
  parts: AiDescriptionPart[];
  name: string;
  hint: string;
  /** The main photo, small: data:image/jpeg;base64,… */
  photo: string | null;
  characteristics: Array<{ name: string; value: string }>;
  tone: (typeof AI_TONES)[number];
  price: string;
  compareAtPrice: string;
  currentShort: string;
  currentDescription: string;
  currentKeywords: string[];
  previous: string;
};

/**
 * What the AI does with a fact it does not know:
 *   ask  — writes «[уточните]» in its place, the seller fills it in before saving (the card);
 *   skip — leaves the line out: the text is saved without a person in between (many products).
 */
export type UnknownFacts = "ask" | "skip";

export function clip(value: unknown, limit: number) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, limit);
}

/** Cuts at the last full sentence that fits, or at the limit. */
function fitText(value: string | null | undefined, limit: number) {
  const text = String(value ?? "").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > limit / 2 ? cut.slice(0, end + 1) : cut.trimEnd();
}

function buildPrompt(input: ProductTextsInput, categoryPath: string, unknown: UnknownFacts) {
  const wanted = new Set(input.parts);
  const facts = [
    `Название: ${input.name}`,
    `Категория: ${categoryPath || "не указана"}`,
    input.characteristics.length > 0
      ? `Характеристики:\n${input.characteristics.map((item) => `- ${item.name}: ${item.value}`).join("\n")}`
      : "Характеристики: не указаны",
    input.price ? `Цена: ${input.price}${input.compareAtPrice ? `, старая цена ${input.compareAtPrice}` : ""}` : "",
    input.currentShort ? `Сейчас краткое описание: ${input.currentShort}` : "",
    input.currentDescription ? `Сейчас полное описание:\n${input.currentDescription}` : "",
    input.currentKeywords.length > 0 ? `Ключевые слова уже есть: ${input.currentKeywords.join(", ")}` : "",
    input.hint ? `Продавец просит учесть: ${input.hint}` : "",
    input.photo ? "Фото товара — во вложении." : "Фото нет.",
  ].filter(Boolean);

  const tasks = [
    wanted.has("short")
      ? "short_description — 1–2 предложения до 250 символов: что это и чем хорош. Без цены и эмодзи."
      : "",
    wanted.has("description")
      ? "description — полное описание до 1500 символов в разметке: строки «## Заголовок», списки «- пункт», " +
        "**жирный** — для одного-двух важных слов. Разделы: «## О товаре» (2–3 предложения), «## Особенности» " +
        "(3–6 пунктов), «## Характеристики» (факты списком). Без цены, скидок, доставки и HTML."
      : "",
    wanted.has("keywords")
      ? `keywords — 5–${AI_MAX_KEYWORDS} слов и фраз в нижнем регистре, как покупатели ищут такой товар: синонимы, ` +
        "разговорные названия, назначение. Не повторяй те, что уже есть."
      : "",
    wanted.has("seo")
      ? "seo_title — до 70 символов: название и главное свойство. seo_description — до 160 символов для " +
        "поисковиков, можно с ценой."
      : "",
  ].filter(Boolean);

  const unknownRule =
    unknown === "ask"
      ? `- Чего не знаешь, но покупателю важно (материал, состав, вес, размеры, страна) — в разделе «Характеристики» ` +
        `напиши строку с «${AI_ASK_MARK}», например «- Материал: ${AI_ASK_MARK}». Не больше трёх таких строк; ` +
        `в других частях «${AI_ASK_MARK}» не пиши.`
      : "- Чего не знаешь (материал, состав, вес, размеры, страна) — не пиши эту строку вовсе: текст сохранится " +
        "без проверки человеком, догадки в нём недопустимы.";

  return [
    "Напиши тексты карточки товара для небольшого магазина.",
    "",
    "Данные товара:",
    ...facts,
    "",
    "Что написать:",
    ...tasks.map((task) => `- ${task}`),
    "",
    "Правила:",
    `- Пиши по-русски. Тон: ${input.tone.prompt}.`,
    "- Не выдумывай факты: только данные выше, просьба продавца и то, что явно видно на фото.",
    unknownRule,
    "- seen_on_photo — 2–5 коротких пунктов о том, что видно на фото и вошло в текст; без фото — пустой список.",
    "- Части, которые не просили, верни как null.",
    input.previous ? `- Это повторный запрос. Напиши заметно иначе, чем прошлый вариант:\n${input.previous}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function cleanKeywords(words: string[] | null, current: string[]) {
  const seen = new Set(current.map((word) => word.toLowerCase()));
  const result: string[] = [];
  for (const raw of words ?? []) {
    const word = String(raw ?? "")
      .replace(/["«»#]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!word || word.length > 60 || seen.has(word)) continue;
    seen.add(word);
    result.push(word);
    if (result.length >= AI_MAX_KEYWORDS) break;
  }
  return result;
}

/** Lines the AI marked as unknown are dropped when nobody will fill them in. */
function withoutAskLines(text: string) {
  return text
    .split("\n")
    .filter((line) => !line.includes(AI_ASK_MARK))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Asks the AI for the parts; throws AiRequestError with a message for the user. */
export async function writeProductTexts(
  input: ProductTextsInput,
  categoryPath: string,
  unknown: UnknownFacts,
): Promise<AiDescriptionDraft> {
  const answer = await requestAiJson<Answer>({
    system: "Ты пишешь тексты карточек товаров для интернет-магазина. Отвечай только JSON по заданной схеме.",
    text: buildPrompt(input, categoryPath, unknown),
    image: input.photo,
    schemaName: "product_texts",
    schema: ANSWER_SCHEMA,
  });

  const wanted = new Set(input.parts);
  const sure = (text: string) => (unknown === "skip" ? withoutAskLines(text) : text);
  return {
    shortDescription: wanted.has("short") ? sure(fitText(answer.short_description, MAX_SHORT_DESCRIPTION_LENGTH)) : null,
    description: wanted.has("description") ? sure(clip(answer.description, MAX_DESCRIPTION_LENGTH)) : null,
    keywords: wanted.has("keywords") ? cleanKeywords(answer.keywords, input.currentKeywords) : null,
    seoTitle: wanted.has("seo") ? sure(fitText(answer.seo_title, SEO_TITLE_LIMIT)) : null,
    seoDescription: wanted.has("seo") ? sure(fitText(answer.seo_description, SEO_DESCRIPTION_LIMIT)) : null,
    seenOnPhoto: input.photo
      ? (Array.isArray(answer.seen_on_photo) ? answer.seen_on_photo : [])
          .map((item) => clip(item, 60))
          .filter(Boolean)
          .slice(0, 5)
      : [],
  };
}
