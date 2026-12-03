import type { Permission } from "@/server/permissions";

// The staff Telegram bot: what the employee card and the server agree on (pure, safe for the browser).

export const TELEGRAM_LINK_HOURS = 48;

export type NoticeKey = "low_stock" | "orders" | "cash_shortage" | "day_summary";

/** Notifications a chat may get; `needs` — the right without which the switch is not offered. */
export const NOTICES: Array<{ key: NoticeKey; label: string; hint: string; needs: Permission[] }> = [
  { key: "low_stock", label: "Мало товара на своей точке", hint: "утром, в 9:00", needs: ["stock.view"] },
  { key: "orders", label: "Новые онлайн-заказы", hint: "заказы, где он менеджер, и новые без менеджера", needs: ["orders.view"] },
  { key: "cash_shortage", label: "Недостача кассы", hint: "при закрытии смены на его точке", needs: ["money.view", "money.cash"] },
  { key: "day_summary", label: "Итоги дня", hint: "выручка, прибыль, касса — в 21:00", needs: ["money.view"] },
];

/** What the bot can do for a role, as the card shows it; `needs` — every right it takes. */
export const BOT_ABILITIES: Array<{ key: string; label: string; needs: Permission[] }> = [
  { key: "search", label: "Найти товар и остатки", needs: ["stock.view"] },
  { key: "barcode", label: "Штрих-код по фото", needs: ["stock.view"] },
  { key: "cost", label: "Закупочная цена", needs: ["stock.cost"] },
  { key: "price", label: "Изменить цену", needs: ["catalog.edit"] },
  { key: "new_product", label: "Новый товар", needs: ["catalog.edit", "stock.draft"] },
  { key: "receipt", label: "Провести приёмку", needs: ["stock.post"] },
  { key: "orders", label: "Подтвердить заказ", needs: ["orders.manage"] },
];

export type TelegramPanelData = {
  /** null: the bot is not set up on the server (TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME). */
  botUsername: string | null;
  /** Why the bot cannot work for this employee yet: no login, access closed, dismissed. */
  blocked: string | null;
  roleLabel: string | null;
  link: {
    username: string | null;
    firstName: string | null;
    linkedAt: string;
    notify: Record<NoticeKey, boolean>;
  } | null;
  /** A link made earlier and not used yet. */
  pendingUntil: string | null;
  abilities: Array<{ key: string; label: string; on: boolean }>;
  notices: Array<{ key: NoticeKey; label: string; hint: string; allowed: boolean }>;
  canManage: boolean;
  /** Why the viewer cannot connect or set up this employee's bot; null when they can. */
  manageNote: string | null;
};

export type TelegramInvite = {
  url: string;
  /** The same link as a QR code, an SVG picture. */
  qrSvg: string;
  expiresAt: string;
};
