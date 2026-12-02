// Description drafts from AI: what the card and the server agree on (pure, safe for the browser).

/** The mark the AI leaves where it lacks a fact; a card with it is not saved. */
export const AI_ASK_MARK = "[уточните]";

export type AiDescriptionPart = "short" | "description" | "keywords" | "seo";

export const AI_DESCRIPTION_PARTS: Array<{ key: AiDescriptionPart; label: string }> = [
  { key: "short", label: "Краткое описание" },
  { key: "description", label: "Полное описание" },
  { key: "keywords", label: "Ключевые слова" },
  { key: "seo", label: "SEO-заголовок и описание" },
];

export type AiTone = "warm" | "selling" | "plain";

export const AI_TONES: Array<{ key: AiTone; label: string; prompt: string }> = [
  { key: "warm", label: "Просто и тепло", prompt: "просто и тепло, как продавец советует знакомому; без восклицательных знаков подряд" },
  { key: "selling", label: "Продающе", prompt: "продающе: выгоды для покупателя и чем товар удобен, но без преувеличений, капслока и слов «лучший», «идеальный»" },
  { key: "plain", label: "Сдержанно", prompt: "сдержанно и по делу, как в каталоге: факты, без эмоций и восклицаний" },
];

export const AI_HINT_LIMIT = 500;
export const AI_MAX_KEYWORDS = 10;

export type AiDescriptionInput = {
  name: string;
  categoryId: string;
  /** "Цвет: белый, чёрный" — the card's characteristics and variant values as shown. */
  characteristics: Array<{ name: string; value: string }>;
  /** Price with the currency, e.g. "3 500 сом", and the old price; only for the SEO text. */
  price: string;
  compareAtPrice: string;
  /** What the seller wants said: "маломерят на полразмера". */
  hint: string;
  tone: AiTone;
  parts: AiDescriptionPart[];
  /** The card's current texts: the AI keeps their facts. */
  currentShort: string;
  currentDescription: string;
  currentKeywords: string[];
  /** The main photo, made small in the browser: data:image/jpeg;base64,… */
  photo: string | null;
  /** "Ещё вариант": the previous text of the part, to write it differently. */
  previous?: string;
};

export type AiDescriptionDraft = {
  shortDescription: string | null;
  description: string | null;
  keywords: string[] | null;
  seoTitle: string | null;
  seoDescription: string | null;
  /** What the AI took from the photo, for the seller to check. */
  seenOnPhoto: string[];
};

export function countAskMarks(...texts: string[]) {
  return texts.reduce((sum, text) => sum + (text.split(AI_ASK_MARK).length - 1), 0);
}
