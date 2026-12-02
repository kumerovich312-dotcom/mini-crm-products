"use client";

import { forwardRef } from "react";

import { barRuns, barcodePattern } from "@/lib/barcode";
import { sheetLayout, type LabelTemplateSettings } from "@/modules/catalog/label-templates";

// One label drawn from a template, in millimetres: the same markup is shown in the designer and printed.

export type LabelContent = {
  productName: string;
  /** "38 / чёрный"; empty for a product without variants. */
  variantTitle: string;
  sku: string;
  barcode: string;
  price: number;
};

export type LabelShop = { companyName: string; currency: string };

const CURRENCY_LABELS: Record<string, string> = { KGS: "сом", KZT: "₸", USD: "$", EUR: "€" };
const moneyFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

export function formatLabelPrice(price: number, currency: string) {
  return `${moneyFormat.format(price)} ${CURRENCY_LABELS[currency] ?? currency}`;
}

function BarcodeBars({ code, heightMm, showDigits }: { code: string; heightMm: number; showDigits: boolean }) {
  const pattern = barcodePattern(code);
  if (!pattern) {
    return (
      <div className="flex items-center justify-center border border-dashed text-center" style={{ height: `${heightMm}mm` }}>
        Неверный штрих-код
      </div>
    );
  }
  const width = pattern.quietLeft + pattern.modules.length + pattern.quietRight;
  return (
    <>
      <svg
        viewBox={`0 0 ${width} 1`}
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        style={{ display: "block", width: "100%", height: `${heightMm}mm` }}
        role="img"
        aria-label={`Штрих-код ${pattern.text}`}
      >
        {barRuns(pattern).map(([x, w]) => (
          <rect key={x} x={x} y={0} width={w} height={1} fill="#000" />
        ))}
      </svg>
      {showDigits ? (
        <div className="text-center font-mono leading-none" style={{ letterSpacing: "0.08em", marginTop: "0.4mm" }}>
          {pattern.text}
        </div>
      ) : null}
    </>
  );
}

export const LabelView = forwardRef<
  HTMLDivElement,
  { item: LabelContent; template: LabelTemplateSettings; shop: LabelShop }
>(function LabelView({ item, template, shop }, ref) {
  const centered = template.align === "center";
  const variant = template.showVariant && item.variantTitle ? item.variantTitle : "";
  const price = template.showPrice ? (
    <span className="shrink-0 whitespace-nowrap font-bold" style={{ fontSize: `${template.pricePt}pt` }}>
      {formatLabelPrice(item.price, shop.currency)}
    </span>
  ) : null;

  return (
    <div
      ref={ref}
      // Rows never shrink: what doesn't fit sticks out at the bottom, where the designer notices it.
      className="flex flex-col overflow-hidden bg-white text-black [&>*]:shrink-0"
      style={{
        width: `${template.widthMm}mm`,
        height: `${template.heightMm}mm`,
        padding: `${template.paddingMm}mm`,
        fontSize: `${template.fontPt}pt`,
        lineHeight: 1.15,
        textAlign: centered ? "center" : "left",
      }}
    >
      {template.showCompany ? (
        <div className="truncate font-semibold uppercase" style={{ fontSize: `${template.fontPt * 0.85}pt` }}>
          {shop.companyName}
        </div>
      ) : null}
      {template.showName ? (
        <div
          className="font-medium"
          style={{
            display: "-webkit-box",
            WebkitLineClamp: template.nameLines,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            wordBreak: "break-word",
          }}
        >
          {item.productName}
        </div>
      ) : null}
      {centered ? (
        <>
          {variant ? <div className="truncate">{variant}</div> : null}
          {price ? <div>{price}</div> : null}
        </>
      ) : variant || price ? (
        <div className="flex items-baseline justify-between gap-1">
          <span className="min-w-0 truncate">{variant}</span>
          {price}
        </div>
      ) : null}
      {template.showSku ? (
        <div className="truncate font-mono" style={{ fontSize: `${template.fontPt * 0.9}pt` }}>
          {item.sku}
        </div>
      ) : null}
      {template.showBarcode ? (
        <div className="mt-auto">
          <BarcodeBars
            code={item.barcode}
            heightMm={template.barcodeHeightMm}
            showDigits={template.showBarcodeDigits}
          />
        </div>
      ) : null}
    </div>
  );
});

/** Page size and breaks: one label per page on a roll, labels on A4 sheets otherwise. */
export function labelPrintCss(template: LabelTemplateSettings) {
  const page = template.paper === "a4" ? "A4 portrait" : `${template.widthMm}mm ${template.heightMm}mm`;
  return `
@page { size: ${page}; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  .label-page { break-after: page; page-break-after: always; overflow: hidden; }
  .label-page:last-child { break-after: auto; page-break-after: auto; }
}`;
}

/** The printed pages. */
export function LabelPrintPages({
  labels,
  template,
  shop,
}: {
  labels: LabelContent[];
  template: LabelTemplateSettings;
  shop: LabelShop;
}) {
  if (template.paper === "roll") {
    return (
      <>
        {labels.map((item, index) => (
          <div
            key={index}
            className="label-page"
            style={{ width: `${template.widthMm}mm`, height: `${template.heightMm}mm` }}
          >
            <LabelView item={item} template={template} shop={shop} />
          </div>
        ))}
      </>
    );
  }
  const layout = sheetLayout(template);
  const sheets: LabelContent[][] = [];
  for (let start = 0; start < labels.length; start += layout.perSheet) {
    sheets.push(labels.slice(start, start + layout.perSheet));
  }
  return (
    <>
      {sheets.map((sheet, index) => (
        <div
          key={index}
          className="label-page"
          style={{
            width: "210mm",
            // A little under 297 mm, so a rounding error never spills onto an extra page.
            height: "296mm",
            paddingTop: `${Math.max(0, layout.marginTopMm - 0.5)}mm`,
            paddingLeft: `${layout.marginLeftMm}mm`,
            display: "grid",
            gridTemplateColumns: `repeat(${layout.columns}, ${template.widthMm}mm)`,
            gridAutoRows: `${template.heightMm}mm`,
          }}
        >
          {sheet.map((item, cell) => (
            <LabelView key={cell} item={item} template={template} shop={shop} />
          ))}
        </div>
      ))}
    </>
  );
}
