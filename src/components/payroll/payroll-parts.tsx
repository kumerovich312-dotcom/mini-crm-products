"use client";

// Shared parts of the payroll screens: the month switcher, the «Как платим» chips, small sums.

import { useEffect, useRef } from "react";
import { Lock } from "lucide-react";

import { selectClassName } from "@/components/ui/select-style";
import { formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { DAY_LETTERS, monthName, type DayCode, type MonthKey, type MonthTab, type Scheme, type SchemeChip } from "@/modules/payroll/types";

/** «34 100», «1 250,5». */
export const money = (value: number) => formatAmount(Math.round(value * 100) / 100);

/** «+2 000», «−500», «0». */
export function signedMoney(value: number) {
  if (Math.abs(value) < 0.005) return "0";
  return `${value > 0 ? "+" : "−"}${money(Math.abs(value))}`;
}

/** «30 000» as the sum fields show it (non-breaking spaces). */
const amountFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
export const amountText = (value: number) => amountFormat.format(Math.round(value * 100) / 100).replace(/\s/g, " ");

/** "2026-11-15" → "15.11". */
export const dayDot = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;
/** "2026-11-15" → "15.11.2026". */
export const dateDot = (date: string) => date.split("-").reverse().join(".");

const STATUS_NOTE = { open: "считаем", current: "идёт" } as const;

/** Months as a segmented switch: the latest five, older ones in a list. */
export function MonthTabs({ tabs, month, today, onOpen }: { tabs: MonthTab[]; month: MonthKey; today: string; onOpen: (month: MonthKey) => void }) {
  const recent = tabs.slice(-5);
  const older = tabs.slice(0, -5).reverse();
  // Five months are wider than a phone: the strip scrolls sideways inside itself and opens at the chosen month.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = strip.current;
    const chosen = box?.querySelector<HTMLElement>("[aria-current]");
    if (box && chosen) box.scrollLeft = chosen.offsetLeft - (box.clientWidth - chosen.offsetWidth) / 2;
  }, [month]);
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      <div ref={strip} className="relative flex max-w-full overflow-x-auto rounded-lg border bg-slate-50 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {recent.map((tab) => (
          <button
            key={tab.month}
            type="button"
            onClick={() => onOpen(tab.month)}
            aria-current={tab.month === month ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-sm transition-colors",
              tab.month === month ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.status === "closed" ? <Lock className="size-3 text-slate-400" aria-label="закрыт" /> : null}
            {monthName(tab.month, today)}
            {tab.status !== "closed" ? (
              <small className={cn("text-[11px]", tab.month === month && tab.status === "open" ? "font-semibold text-emerald-600" : "text-slate-400")}>
                {STATUS_NOTE[tab.status]}
              </small>
            ) : null}
          </button>
        ))}
      </div>
      {older.length > 0 ? (
        <select
          className={cn(selectClassName, "w-40")}
          value={older.some((tab) => tab.month === month) ? month : ""}
          onChange={(event) => event.target.value && onOpen(event.target.value)}
          aria-label="Другой месяц"
        >
          <option value="">Раньше…</option>
          {older.map((tab) => (
            <option key={tab.month} value={tab.month}>
              {monthName(tab.month)}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

const CHIP_TONES: Record<SchemeChip["tone"], string> = {
  monthly: "bg-blue-50 text-blue-700",
  day: "bg-emerald-50 text-emerald-700",
  percent: "bg-violet-50 text-violet-700",
  sales: "bg-sky-50 text-sky-700",
  piece: "bg-amber-50 text-amber-700",
};

export function SchemeChips({ chips }: { chips: SchemeChip[] }) {
  if (chips.length === 0) return <span className="text-xs text-muted-foreground">нет схемы</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <span key={chip.text} className={cn("whitespace-nowrap rounded-md px-2 py-0.5 text-xs", CHIP_TONES[chip.tone])}>
          {chip.text}
        </span>
      ))}
    </span>
  );
}

const AVATAR_COLORS = ["bg-blue-500", "bg-violet-500", "bg-sky-500", "bg-amber-500", "bg-slate-500", "bg-emerald-500", "bg-pink-500", "bg-red-500"];

export function Avatar({ name, className }: { name: string; className?: string }) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white",
        AVATAR_COLORS[hash % AVATAR_COLORS.length],
        className,
      )}
      aria-hidden
    >
      {letters || "?"}
    </span>
  );
}

/** The parts of a scheme as label → value lines. */
export function schemeLines(scheme: Scheme, unit: string): Array<{ label: string; value: string; note?: string }> {
  const lines: Array<{ label: string; value: string; note?: string }> = [];
  if (scheme.monthly) lines.push({ label: "Оклад в месяц", value: `${money(scheme.monthly)} ${unit}`, note: "дни «без оплаты», приём и увольнение в середине месяца — по дням" });
  if (scheme.dayRate) lines.push({ label: "За выход", value: `${money(scheme.dayRate)} ${unit}`, note: "за каждый выход по табелю" });
  if (scheme.percent) {
    lines.push({
      label: "Процент",
      value: `${money(scheme.percent)}% выручки ${scheme.percentBase === "point" ? "точки" : "всех точек"}`,
      note:
        scheme.percentBase === "point"
          ? `«${scheme.percentPointName ?? "точка"}», в дни выходов, статья «${scheme.percentCategoryName ?? ""}»`
          : `за месяц, статья «${scheme.percentCategoryName ?? ""}»`,
    });
  }
  if (scheme.salesPercent) {
    lines.push({
      label: "Процент от своих продаж",
      value: `${money(scheme.salesPercent)}% ${scheme.salesBase === "margin" ? "от наценки" : "от суммы продаж"}`,
      note: "чеки в кассе под своим входом и онлайн-заказы, где сотрудник менеджер; возвраты по ним вычитаются",
    });
  }
  for (const piece of scheme.pieces) lines.push({ label: "Сдельно", value: `${piece.name} — ${money(piece.rate)} ${unit}`, note: "количество вносят в расчёт месяца" });
  if (scheme.advance) lines.push({ label: "Обычный аванс", value: `${money(scheme.advance)} ${unit}`, note: "подставляется в «Аванс за месяц»" });
  return lines;
}

/** «оклад 28 000 + 2% выручки», for «Раньше: …». */
export function schemeShort(scheme: Scheme): string {
  const parts = [
    scheme.monthly ? `оклад ${money(scheme.monthly)}` : null,
    scheme.dayRate ? `${money(scheme.dayRate)} за выход` : null,
    scheme.percent ? `${money(scheme.percent)}%` : null,
    scheme.salesPercent ? `${money(scheme.salesPercent)}% своих продаж` : null,
    scheme.pieces.length ? "сдельно" : null,
  ].filter(Boolean);
  return parts.join(" + ") || "—";
}

const CELL_TONES: Record<DayCode, string> = {
  work: "bg-primary text-white",
  off: "text-slate-300",
  unpaid: "border border-red-200 bg-red-50 text-red-600",
  sick: "bg-amber-100 text-amber-700",
  vacation: "bg-sky-100 text-sky-700",
};

/** A timesheet day: В / Н / Б / О, with a green dot when the выход comes from a cash shift. */
export function DayMark({ code, fromShift, className }: { code: DayCode; fromShift?: boolean; className?: string }) {
  return (
    <span className={cn("relative inline-grid size-[22px] place-items-center rounded-md text-[11px] font-bold", CELL_TONES[code], className)}>
      {DAY_LETTERS[code]}
      {code === "work" && fromShift ? <i className="absolute -right-0.5 -top-0.5 size-[7px] rounded-full border-[1.5px] border-white bg-emerald-500" /> : null}
    </span>
  );
}
