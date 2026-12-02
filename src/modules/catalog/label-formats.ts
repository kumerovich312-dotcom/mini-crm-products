// Label sizes for printing product labels with a barcode. Shared by the label page and the product list.

/** Products one print may take (the product list sends the filtered ones). */
export const MAX_LABEL_PRODUCTS = 100;
/** Labels in one print, all rows together. */
export const MAX_LABELS = 1000;

export type LabelFormatId = "58x40" | "40x30" | "30x20" | "a4-70x37";

export type LabelFormat = {
  id: LabelFormatId;
  name: string;
  hint: string;
  widthMm: number;
  heightMm: number;
  /** null: a label printer, one label per page; otherwise labels on an A4 sheet. */
  sheet: { columns: number; rows: number; topMm: number } | null;
  /** Lines of the product name that fit. */
  nameLines: number;
  /** Small labels leave out the SKU line. */
  showSku: boolean;
  fontPt: number;
  pricePt: number;
  barcodeHeightMm: number;
};

export const LABEL_FORMATS: LabelFormat[] = [
  {
    id: "58x40",
    name: "58 × 40 мм",
    hint: "Термопринтер этикеток",
    widthMm: 58,
    heightMm: 40,
    sheet: null,
    nameLines: 2,
    showSku: true,
    fontPt: 8,
    pricePt: 13,
    barcodeHeightMm: 13,
  },
  {
    id: "40x30",
    name: "40 × 30 мм",
    hint: "Термопринтер этикеток",
    widthMm: 40,
    heightMm: 30,
    sheet: null,
    nameLines: 2,
    showSku: true,
    fontPt: 6.5,
    pricePt: 10,
    barcodeHeightMm: 9,
  },
  {
    id: "30x20",
    name: "30 × 20 мм",
    hint: "Термопринтер, маленькие",
    widthMm: 30,
    heightMm: 20,
    sheet: null,
    nameLines: 1,
    showSku: false,
    fontPt: 5.5,
    pricePt: 7.5,
    barcodeHeightMm: 7,
  },
  {
    id: "a4-70x37",
    name: "A4, 24 на листе (70 × 37 мм)",
    hint: "Обычный принтер, самоклеящаяся бумага",
    widthMm: 70,
    heightMm: 37,
    sheet: { columns: 3, rows: 8, topMm: 0.5 },
    nameLines: 2,
    showSku: true,
    fontPt: 8,
    pricePt: 13,
    barcodeHeightMm: 12,
  },
];

export function labelFormat(id: string): LabelFormat {
  return LABEL_FORMATS.find((format) => format.id === id) ?? LABEL_FORMATS[0];
}
