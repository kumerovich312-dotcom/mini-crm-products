"use client";

import { CircleEllipsis, Globe, Instagram, MessageCircle, Phone, Send, Store, User } from "lucide-react";

import { TIME_ZONE } from "@/components/money/money-parts";
import { cn } from "@/lib/utils";
import { CUSTOMER_SOURCE_LABELS, type CustomerSource } from "@/modules/customers/types";
import { CHANNEL_LABELS, STATUS_LABELS, type OrderChannel, type OrderStatus } from "@/modules/orders/types";

// Small pieces shared by the customers list, the card and the dialog.

const AVATAR_COLORS = ["bg-blue-500", "bg-violet-500", "bg-sky-500", "bg-amber-500", "bg-slate-500", "bg-emerald-500", "bg-pink-500", "bg-red-500"];

/** «Жылдыз Абдыкадырова» → «ЖА», «ОсОО «Спорт Ош»» → «ОС». */
export function initials(name: string) {
  const words = name.replace(/[«»"']/g, " ").split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** A round avatar with initials; «Розничный покупатель» — a grey person. */
export function CustomerAvatar({
  name,
  seed,
  retail,
  size = "md",
  className,
}: {
  name: string;
  seed: string;
  retail?: boolean;
  size?: "xs" | "md" | "lg";
  className?: string;
}) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const sizes = { xs: "size-[22px] text-[10px]", md: "size-9 text-[13px]", lg: "size-14 text-lg" };
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
        sizes[size],
        retail ? "bg-slate-400" : AVATAR_COLORS[hash % AVATAR_COLORS.length],
        className,
      )}
    >
      {retail ? <User className={size === "lg" ? "size-6" : "size-4"} /> : initials(name)}
    </span>
  );
}

export function VipTag({ className }: { className?: string }) {
  return <span className={cn("inline-flex items-center rounded px-1.5 py-px text-[11px] font-bold leading-4 text-amber-800 bg-amber-100", className)}>VIP</span>;
}

export function SystemTag() {
  return <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-px text-[11px] font-bold leading-4 text-slate-600">системный</span>;
}

const CHANNEL_STYLE: Record<OrderChannel, { icon: typeof Store; tone: string }> = {
  shop: { icon: Store, tone: "bg-amber-50 text-amber-600" },
  whatsapp: { icon: MessageCircle, tone: "bg-green-100 text-green-600" },
  instagram: { icon: Instagram, tone: "bg-pink-100 text-pink-600" },
  telegram: { icon: Send, tone: "bg-sky-100 text-sky-600" },
  phone: { icon: Phone, tone: "bg-slate-100 text-slate-600" },
  site: { icon: Globe, tone: "bg-blue-50 text-blue-700" },
  other: { icon: CircleEllipsis, tone: "bg-slate-100 text-slate-500" },
};

const isChannel = (value: string): value is OrderChannel => value in CHANNEL_STYLE;

/** A coloured square with the channel's icon: магазин, WhatsApp, Instagram… */
export function ChannelIcon({ channel, className }: { channel: string; className?: string }) {
  const key = isChannel(channel) ? channel : "other";
  const style = CHANNEL_STYLE[key];
  const Icon = style.icon;
  const label = CHANNEL_LABELS[key];
  return (
    <span title={label} aria-label={label} className={cn("inline-flex size-[22px] shrink-0 items-center justify-center rounded-md", style.tone, className)}>
      <Icon className="size-3.5" />
    </span>
  );
}

/** Where the customer came from: icon and label, «—» when unknown. */
export function SourceCell({ source }: { source: CustomerSource | null }) {
  if (!source) return <span className="text-slate-300">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <ChannelIcon channel={source} />
      {CUSTOMER_SOURCE_LABELS[source]}
    </span>
  );
}

/** «пришёл из Instagram», «позвонил по телефону». */
export const SOURCE_PHRASES: Record<CustomerSource, string | null> = {
  shop: "пришёл в магазин",
  whatsapp: "написал в WhatsApp",
  instagram: "пришёл из Instagram",
  telegram: "написал в Telegram",
  phone: "позвонил по телефону",
  site: "пришёл с сайта",
  other: null,
};

const STATUS_TONE: Record<OrderStatus, string> = {
  new: "bg-amber-100 text-amber-800",
  confirmed: "bg-blue-50 text-blue-700",
  packed: "bg-violet-50 text-violet-700",
  shipped: "bg-cyan-50 text-cyan-700",
  handed: "bg-green-50 text-green-700",
  done: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-slate-100 text-slate-500 line-through",
};

export function OrderStatusBadge({ status }: { status: string }) {
  const key = (status in STATUS_TONE ? status : "new") as OrderStatus;
  return (
    <span className={cn("inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS_TONE[key])}>
      {STATUS_LABELS[key] ?? status}
    </span>
  );
}

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** An ISO moment → "2026-12-03" in the shop's time zone. */
export function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const parts = dayFormat.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "2026-12-03" → "03.12.2026". */
export function fullDate(date: string) {
  const [year, month, day] = date.split("-");
  return `${day}.${month}.${year}`;
}

/** «1 заказ», «2 заказа», «5 заказов». */
export function plural(count: number, one: string, few: string, many: string) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «№ 0231» for online orders; a till receipt «Т1-0015» as is. */
export function orderLabel(number: string) {
  return /^\d+$/.test(number) ? `№ ${number}` : number;
}
