// Telegram Bot API for the server: messages to staff chats, sent by the job queue only.
// Settings in .env.local:
//   TELEGRAM_BOT_TOKEN    — the bot's token from @BotFather; never logged;
//   TELEGRAM_BOT_USERNAME — its @name without "@", for the «Подключить Telegram» links;
//   TELEGRAM_API_BASE_URL — another address of the Bot API, e.g. a local stand-in for tests.

const DEFAULT_BASE_URL = "https://api.telegram.org";

export function telegramBotUsername(): string | null {
  return process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || null;
}

export function isTelegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && telegramBotUsername());
}

export type InlineButton = { text: string; callback_data: string } | { text: string; url: string };

/** A refusal of the Bot API. permanent: another try will not help (blocked by the user, chat gone). */
export class TelegramError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "TelegramError";
  }
}

export async function telegramCall<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new TelegramError("TELEGRAM_BOT_TOKEN is not set.", false);
  const baseUrl = (process.env.TELEGRAM_API_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${baseUrl}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;
    if (payload?.ok) return payload.result as T;
    const code = payload?.error_code ?? response.status;
    const description = `${method}: ${code} ${payload?.description ?? response.statusText}`.slice(0, 300);
    if (code === 429) throw new TelegramError(description, false, payload?.parameters?.retry_after ?? 30);
    // 400 (bad chat or text) and 403 (the user blocked the bot) will not pass on another try.
    throw new TelegramError(description, code === 400 || code === 403);
  } finally {
    clearTimeout(timer);
  }
}

export function sendTelegramMessage(chatId: number | string, text: string, buttons: InlineButton[][] = []) {
  return telegramCall<{ message_id: number }>("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
}

/** Text for parse_mode HTML. */
export function html(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** A link into the panel for the buttons «Открыть в CRM»; null without PUBLIC_APP_URL. */
export function appUrl(path: string): string | null {
  const base = process.env.PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  return base && /^https?:\/\//.test(base) ? `${base}${path}` : null;
}
