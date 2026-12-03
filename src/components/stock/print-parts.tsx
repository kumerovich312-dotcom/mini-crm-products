"use client";

// Shared parts of the printed stock forms (count sheet, receipt act): a toolbar that never prints,
// an A4 sheet on a grey background on screen and plain paper in print.

import Link from "next/link";
import { ChevronLeft, FileQuestion, Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

const PRINT_CSS = `
@page { size: A4 portrait; margin: 12mm; }
.print-sheet { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.print-sheet table { width: 100%; border-collapse: collapse; font-size: 12px; }
.print-sheet th { background: #f3f4f6; color: #333; font-size: 10px; text-transform: uppercase; letter-spacing: .02em;
  font-weight: 600; text-align: left; padding: 5px 6px; border: 1px solid #cfd4dc; }
.print-sheet td { padding: 5px 6px; border: 1px solid #cfd4dc; vertical-align: top; }
.print-sheet .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.print-sheet .mono { font: 11px ui-monospace, Consolas, monospace; color: #444; }
.print-sheet tr.group td { background: #fafafa; font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: .03em; }
.print-sheet tr { break-inside: avoid; }
@media print {
  html, body { background: #fff !important; }
  .print-sheet { box-shadow: none !important; margin: 0 !important; padding: 0 !important; width: auto !important; min-height: 0 !important; }
}`;

const TIME_ZONE = "Asia/Bishkek";

/** "03.12.2026, 10:05" in the shop's time. */
export function printDateTime(iso: string) {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TIME_ZONE,
  });
}

/** "2026-12-03" → "03.12.2026". */
export function printDate(value: string) {
  return value.split("-").reverse().join(".");
}

export function PrintPage({
  back,
  options,
  actions,
  landscape = false,
  children,
}: {
  back: { href: string; label: string };
  options?: React.ReactNode;
  actions?: React.ReactNode;
  /** A4 on its side: wide tables such as the timesheet. */
  landscape?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-slate-200/70 print:min-h-0 print:bg-white">
      <style>{landscape ? `${PRINT_CSS}
@page { size: A4 landscape; margin: 10mm; }` : PRINT_CSS}</style>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-b bg-white px-6 py-3 shadow-sm print:hidden">
        <Link href={back.href} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft className="size-4" />
          {back.label}
        </Link>
        {options ? <span className="h-6 w-px bg-border" /> : null}
        {options}
        <div className="ml-auto flex flex-wrap gap-2">
          {actions}
          <Button onClick={() => window.print()}>
            <Printer />
            Печать
          </Button>
        </div>
      </div>
      <div
        className={
          landscape
            ? "print-sheet mx-auto my-6 min-h-[210mm] w-[297mm] bg-white px-[10mm] py-[10mm] text-[12px] leading-snug text-black shadow-lg"
            : "print-sheet mx-auto my-6 min-h-[297mm] w-[210mm] bg-white px-[14mm] py-[12mm] text-[12.5px] leading-snug text-black shadow-lg"
        }
      >
        {children}
      </div>
    </div>
  );
}

export function PrintOption({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" className="size-4 accent-[hsl(var(--primary))]" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

/** Title block: the form's name and the document on the left, the company and the time on the right. */
export function PrintHead({ title, subtitle, right }: { title: string; subtitle: string; right: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <h1 className="text-lg font-bold">{title}</h1>
        <div className="mt-0.5 text-[12px] text-slate-600">{subtitle}</div>
      </div>
      <div className="text-right text-[11.5px] leading-relaxed text-slate-600">{right}</div>
    </div>
  );
}

/** Two columns of «label: value». */
export function PrintMeta({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <div className="my-3.5 grid grid-cols-2 gap-x-6 gap-y-1">
      {items.map(([label, value]) => (
        <div key={label}>
          <span className="text-slate-600">{label}:</span> <b>{value}</b>
        </div>
      ))}
    </div>
  );
}

export function PrintSignatures({ left, right }: { left: string; right: string }) {
  return (
    <div className="mt-7 grid grid-cols-2 gap-7 text-[12px] text-slate-600" style={{ breakInside: "avoid" }}>
      <div className="border-t border-slate-700 pt-1">{left}</div>
      <div className="border-t border-slate-700 pt-1">{right}</div>
    </div>
  );
}

export function PrintError({ text, back }: { text: string; back?: { href: string; label: string } }) {
  return (
    <div className="grid min-h-screen place-items-center bg-slate-50 p-6">
      <div className="max-w-sm rounded-xl border bg-white p-6 text-center shadow-sm">
        <FileQuestion className="mx-auto size-8 text-muted-foreground" />
        <p className="mt-3 font-medium">Не получилось открыть</p>
        <p className="mt-1 text-sm text-muted-foreground">{text}</p>
        <Link href={back?.href ?? "/dashboard/stock/documents"} className="mt-4 inline-block text-sm text-primary hover:underline">
          {back?.label ?? "К документам"}
        </Link>
      </div>
    </div>
  );
}
