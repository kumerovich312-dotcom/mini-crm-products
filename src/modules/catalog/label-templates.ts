// Label templates: what a label looks like (size, what is printed, font sizes). Shared by the label
// designer, the print page and the server. Pure data and functions, no database access.
// The database keeps the same limits (migration 0007).

/** Products one print may take (the product list sends the filtered ones). */
export const MAX_LABEL_PRODUCTS = 100;
/** Labels in one print, all rows together. */
export const MAX_LABELS = 1000;
/** Templates one company may keep. */
export const MAX_LABEL_TEMPLATES = 30;

export type LabelPaper = "roll" | "a4";
export type LabelAlign = "left" | "center";

export type LabelTemplateSettings = {
  name: string;
  /** "roll": a label printer, one label per page; "a4": labels on an A4 sheet. */
  paper: LabelPaper;
  widthMm: number;
  heightMm: number;
  paddingMm: number;
  align: LabelAlign;
  showCompany: boolean;
  showName: boolean;
  nameLines: number;
  showVariant: boolean;
  showPrice: boolean;
  showSku: boolean;
  showBarcode: boolean;
  showBarcodeDigits: boolean;
  fontPt: number;
  pricePt: number;
  barcodeHeightMm: number;
};

export type LabelTemplate = LabelTemplateSettings & { id: string; isDefault: boolean };

export const LABEL_LIMITS = {
  widthMm: { min: 15, max: 150, label: "Ширина" },
  heightMm: { min: 10, max: 150, label: "Высота" },
  paddingMm: { min: 0, max: 5, label: "Отступ от края" },
  nameLines: { min: 1, max: 4, label: "Строк названия" },
  fontPt: { min: 4, max: 20, label: "Шрифт" },
  pricePt: { min: 4, max: 40, label: "Шрифт цены" },
  barcodeHeightMm: { min: 4, max: 80, label: "Высота штрих-кода" },
} as const;

export type LabelNumberField = keyof typeof LABEL_LIMITS;

/** Usual label sizes: thermal rolls and A4 sheets of self-adhesive labels. */
export const LABEL_SIZE_PRESETS: Array<{ paper: LabelPaper; widthMm: number; heightMm: number }> = [
  { paper: "roll", widthMm: 58, heightMm: 40 },
  { paper: "roll", widthMm: 58, heightMm: 30 },
  { paper: "roll", widthMm: 43, heightMm: 25 },
  { paper: "roll", widthMm: 40, heightMm: 30 },
  { paper: "roll", widthMm: 30, heightMm: 20 },
  { paper: "roll", widthMm: 100, heightMm: 50 },
  { paper: "a4", widthMm: 70, heightMm: 37 },
  { paper: "a4", widthMm: 52.5, heightMm: 29.7 },
  { paper: "a4", widthMm: 105, heightMm: 42.4 },
];

function roundHalf(value: number) {
  return Math.round(value * 2) / 2;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Font sizes, barcode height and what fits for a label of this size. */
export function recommendedForSize(widthMm: number, heightMm: number) {
  const fontPt = clamp(roundHalf(3 + heightMm * 0.125), 5, 12);
  return {
    paddingMm: widthMm <= 30 ? 1 : widthMm <= 45 ? 1.2 : 1.5,
    fontPt,
    pricePt: clamp(roundHalf(fontPt * 1.6), 6, 24),
    barcodeHeightMm: clamp(roundHalf(heightMm * 0.33), 5, 30),
    nameLines: heightMm <= 22 ? 1 : 2,
    showSku: heightMm >= 25,
  };
}

/** A new template: the usual 58 x 40 mm thermal label. */
export function newLabelTemplateSettings(name = "Новая этикетка"): LabelTemplateSettings {
  return {
    name,
    paper: "roll",
    widthMm: 58,
    heightMm: 40,
    align: "left",
    showCompany: false,
    showName: true,
    showVariant: true,
    showPrice: true,
    showBarcode: true,
    showBarcodeDigits: true,
    ...recommendedForSize(58, 40),
  };
}

/** How labels sit on an A4 sheet: as many as fit, the block centred on the page. */
export function sheetLayout(template: Pick<LabelTemplateSettings, "widthMm" | "heightMm">) {
  const columns = Math.max(1, Math.floor((210 + 0.01) / template.widthMm));
  const rows = Math.max(1, Math.floor((297 + 0.01) / template.heightMm));
  return {
    columns,
    rows,
    perSheet: columns * rows,
    marginLeftMm: Math.max(0, (210 - columns * template.widthMm) / 2),
    marginTopMm: Math.max(0, (297 - rows * template.heightMm) / 2),
  };
}

/** "58 × 40 мм" or "70 × 37 мм, 24 на листе A4". */
export function labelSizeText(template: Pick<LabelTemplateSettings, "paper" | "widthMm" | "heightMm">) {
  const size = `${formatMm(template.widthMm)} × ${formatMm(template.heightMm)} мм`;
  return template.paper === "a4" ? `${size}, ${sheetLayout(template).perSheet} на листе A4` : size;
}

/** "1 этикетка", "3 этикетки", "24 этикетки", "25 этикеток". */
export function labelCountText(count: number) {
  const lastTwo = count % 100;
  const last = count % 10;
  const word =
    lastTwo >= 11 && lastTwo <= 14 ? "этикеток" : last === 1 ? "этикетка" : last >= 2 && last <= 4 ? "этикетки" : "этикеток";
  return `${count} ${word}`;
}

export function formatMm(value: number) {
  return String(value).replace(".", ",");
}

/** Why the template can't be saved, or null. Numbers must already be numbers. */
export function labelTemplateProblem(template: LabelTemplateSettings): string | null {
  const name = template.name.trim();
  if (!name) return "Введите название шаблона.";
  if (name.length > 60) return "Название шаблона — не длиннее 60 символов.";
  if (template.paper !== "roll" && template.paper !== "a4") return "Выберите бумагу: рулон или лист A4.";
  if (template.align !== "left" && template.align !== "center") return "Выберите выравнивание.";
  for (const [key, limit] of Object.entries(LABEL_LIMITS) as Array<[LabelNumberField, (typeof LABEL_LIMITS)[LabelNumberField]]>) {
    const value = template[key];
    if (!Number.isFinite(value) || value < limit.min || value > limit.max) {
      return `${limit.label}: от ${formatMm(limit.min)} до ${formatMm(limit.max)}.`;
    }
  }
  if (!Number.isInteger(template.nameLines)) return "Строк названия — целое число.";
  if (template.paddingMm * 2 >= Math.min(template.widthMm, template.heightMm)) {
    return "Отступ от края слишком большой для такой этикетки.";
  }
  const printsSomething =
    template.showCompany ||
    template.showName ||
    template.showVariant ||
    template.showPrice ||
    template.showSku ||
    template.showBarcode;
  if (!printsSomething) return "Выберите, что печатать на этикетке.";
  return null;
}
