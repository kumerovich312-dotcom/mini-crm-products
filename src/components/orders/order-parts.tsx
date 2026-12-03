"use client";

import { Globe, MessageCircle, Phone, Send, Store, Instagram, CircleDot } from "lucide-react";

import { money } from "@/components/money/money-parts";
import { cn } from "@/lib/utils";
import { CHANNEL_LABELS, PAY_TERM_LABELS, STATUS_LABELS, type OrderChannel, type OrderStatus, type PayTerm } from "@/modules/orders/types";

export const TIME_ZONE = "Asia/Bishkek";

const CHANNEL_STYLE: Record<OrderChannel, { icon: typeof Store; className: string }> = {
  shop: { icon: Store, className: "bg-slate-100 text-slate-600" },
  whatsapp: { icon: MessageCircle, className: "bg-emerald-100 text-emerald-700" },
  instagram: { icon: Instagram, className: "bg-pink-100 text-pink-700" },
  telegram: { icon: Send, className: "bg-sky-100 text-sky-700" },
  phone: { icon: Phone, className: "bg-amber-100 text-amber-700" },
  site: { icon: Globe, className: "bg-indigo-100 text-indigo-700" },
  other: { icon: CircleDot, className: "bg-slate-100 text-slate-600" },
};

export function ChannelIcon({ channel, className }: { channel: OrderChannel; className?: string }) {
  const style = CHANNEL_STYLE[channel] ?? CHANNEL_STYLE.other;
  const Icon = style.icon;
  return (
    <span title={CHANNEL_LABELS[channel]} className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-full", style.className, className)}>
      <Icon className="size-3" />
    </span>
  );
}

export const STATUS_STYLE: Record<OrderStatus, { dot: string; badge: string }> = {
  new: { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-700 ring-amber-200" },
  confirmed: { dot: "bg-blue-500", badge: "bg-blue-50 text-blue-700 ring-blue-200" },
  packed: { dot: "bg-violet-500", badge: "bg-violet-50 text-violet-700 ring-violet-200" },
  shipped: { dot: "bg-sky-500", badge: "bg-sky-50 text-sky-700 ring-sky-200" },
  handed: { dot: "bg-emerald-500", badge: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  done: { dot: "bg-emerald-600", badge: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  cancelled: { dot: "bg-slate-400", badge: "bg-slate-100 text-slate-500 ring-slate-200" },
};

export function StatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset", STATUS_STYLE[status].badge, className)}>
      {STATUS_LABELS[status]}
    </span>
  );
}

/** «оплачен», «предоплата 3 000», «в долг», «при получении», «не оплачен». */
export function PayState({
  total,
  paid,
  due,
  payTerm,
  cancelled,
}: {
  total: number;
  paid: number;
  due: number;
  payTerm: PayTerm;
  cancelled?: boolean;
}) {
  if (cancelled) return <span className="text-xs text-muted-foreground">—</span>;
  let text: string;
  let tone: string;
  if (due <= 0.004 && total > 0) {
    text = "оплачен";
    tone = "bg-emerald-50 text-emerald-700";
  } else if (paid > 0) {
    text = `оплачено ${money(paid)}`;
    tone = "bg-blue-50 text-blue-700";
  } else if (payTerm === "debt") {
    text = "в долг";
    tone = "bg-orange-50 text-orange-700";
  } else if (payTerm === "on_delivery") {
    text = PAY_TERM_LABELS.on_delivery;
    tone = "bg-slate-100 text-slate-600";
  } else {
    text = "не оплачен";
    tone = "bg-red-50 text-red-600";
  }
  return <span className={cn("inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium", tone)}>{text}</span>;
}

const AVATAR_COLORS = ["bg-blue-500", "bg-pink-500", "bg-emerald-500", "bg-amber-500", "bg-violet-500", "bg-sky-500", "bg-rose-500", "bg-teal-500"];

export function initials(name: string) {
  return (
    name
      .replace(/[«»"]/g, "")
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md" | "lg"; className?: string }) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
        AVATAR_COLORS[hash % AVATAR_COLORS.length],
        size === "sm" ? "size-5 text-[9px]" : size === "lg" ? "size-11 text-sm" : "size-8 text-xs",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

/** «12 мин», «2 ч», «вчера», «28.11» — how long ago an order came. */
export function agoText(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.round(minutes / 60);
  const day = (value: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date(value));
  if (day(Date.parse(iso)) === day(now)) return `${hours} ч`;
  if (day(Date.parse(iso)) === day(now - 86_400_000)) return "вчера";
  return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: TIME_ZONE }).format(new Date(iso));
}

/** «03.12 в 10:02». */
export function dateTime(iso: string) {
  const date = new Date(iso);
  const day = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: TIME_ZONE }).format(date);
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE }).format(date);
  return `${day} в ${time}`;
}

/** «до завтра 14:08», «до 15:30». */
export function reserveText(iso: string) {
  const date = new Date(iso);
  const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE }).format(date);
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(value);
  if (date.getTime() < Date.now()) return "резерв истёк";
  return day(date) === day(new Date()) ? `резерв до ${time}` : `резерв до завтра ${time}`;
}

/** 1 → «1», 1.5 → «1,5». */
export const quantityText = (value: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
