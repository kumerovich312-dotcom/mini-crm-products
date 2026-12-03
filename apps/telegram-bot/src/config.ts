import "dotenv/config";

// Settings of the staff bot (.env next to package.json). The bot keeps no data and has no database:
// it asks the CRM what to answer (CRM_URL/api/internal/telegram) with the shared secret.

const trimmed = (name: string) => process.env[name]?.trim() ?? "";

export const config = {
  /** From @BotFather; never logged. */
  token: trimmed("TELEGRAM_BOT_TOKEN"),
  /** Another address of the Bot API, e.g. a local stand-in for tests. */
  apiBase: (trimmed("TELEGRAM_API_BASE_URL") || "https://api.telegram.org").replace(/\/+$/, ""),
  /** The CRM (Next.js app) as the bot reaches it, e.g. http://127.0.0.1:3000. */
  crmUrl: (trimmed("CRM_URL") || "http://127.0.0.1:3000").replace(/\/+$/, ""),
  /** The same INTERNAL_API_SECRET as in the CRM's .env.local, at least 32 characters. */
  secret: trimmed("INTERNAL_API_SECRET"),
  /** webhook (the server) or polling (a computer without a public address, tests). */
  mode: trimmed("BOT_MODE") === "polling" ? ("polling" as const) : ("webhook" as const),
  /** Telegram sends it in x-telegram-bot-api-secret-token. */
  webhookSecret: trimmed("TELEGRAM_WEBHOOK_SECRET"),
  /** The public https address of /telegram/webhook; set at start when given. */
  webhookUrl: trimmed("TELEGRAM_WEBHOOK_URL"),
  port: Number(trimmed("PORT") || 3100),
  host: trimmed("BOT_HOST") || "127.0.0.1",
};

/** What is missing to start, in plain words. */
export function configProblems(): string[] {
  const problems: string[] = [];
  if (!/^\d+:[\w-]{10,}$/.test(config.token)) problems.push("TELEGRAM_BOT_TOKEN: нужен токен бота от @BotFather.");
  if (config.secret.length < 32) problems.push("INTERNAL_API_SECRET: тот же секрет, что в .env.local CRM, не короче 32 символов.");
  if (config.mode === "webhook" && config.webhookSecret.length < 16) {
    problems.push("TELEGRAM_WEBHOOK_SECRET: случайная строка не короче 16 символов (или BOT_MODE=polling).");
  }
  return problems;
}
