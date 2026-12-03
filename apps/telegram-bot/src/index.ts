import dns from "node:dns";

import Fastify from "fastify";
import { Agent, setGlobalDispatcher } from "undici";

import { config, configProblems } from "./config.js";
import { handleUpdate } from "./conversation.js";
import { checkRateLimit } from "./rateLimit.js";
import { tg, type TgUpdate } from "./telegram.js";

// The staff Telegram bot: it carries the conversation and asks the CRM what to answer. Business
// rules, rights and data live in the CRM. Two ways to get messages:
//   BOT_MODE=webhook (the server): Telegram calls POST /telegram/webhook;
//   BOT_MODE=polling (a computer without a public address, tests): the bot asks Telegram itself.

dns.setDefaultResultOrder("ipv4first");
setGlobalDispatcher(new Agent({ connect: { timeout: 5000 }, keepAliveTimeout: 60_000, keepAliveMaxTimeout: 120_000 }));

const ALLOWED_UPDATES = ["message", "callback_query"];
const COMMANDS = [
  { command: "start", description: "Меню" },
  { command: "new", description: "Новый товар по фото и голосу" },
  { command: "low", description: "Что заканчивается" },
  { command: "cancel", description: "Отменить" },
];

let stopping = false;

async function poll() {
  await tg("deleteWebhook", { drop_pending_updates: false });
  let offset = 0;
  console.log("telegram bot polling", { crm: config.crmUrl });
  while (!stopping) {
    try {
      const updates = await tg<TgUpdate[]>("getUpdates", { offset, timeout: 25, allowed_updates: ALLOWED_UPDATES }, 35_000);
      for (const update of updates) {
        offset = Math.max(offset, update.update_id + 1);
        void handleUpdate(update);
      }
    } catch (error) {
      console.error("telegram polling failed", { message: error instanceof Error ? error.message : String(error) });
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

async function serveWebhook() {
  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 1024 * 1024 });

  app.post<{ Body: TgUpdate }>("/telegram/webhook", async (request, reply) => {
    const ip = request.ip || "unknown";
    if (request.headers["x-telegram-bot-api-secret-token"] !== config.webhookSecret) {
      const limit = checkRateLimit(`auth-fail:${ip}`, 30, 60_000);
      if (!limit.allowed) return reply.code(429).header("Retry-After", String(limit.retryAfterSec)).send({ error: "Too many requests" });
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const limit = checkRateLimit(`webhook:${ip}`, 600, 60_000);
    if (!limit.allowed) return reply.code(429).header("Retry-After", String(limit.retryAfterSec)).send({ error: "Too many requests" });
    // Answer Telegram at once; the reply to the user goes on its own.
    void handleUpdate(request.body);
    return reply.send({ ok: true });
  });
  app.get("/health", async () => ({ ok: true }));

  await app.listen({ port: config.port, host: config.host });
  if (config.webhookUrl) {
    await tg("setWebhook", {
      url: config.webhookUrl,
      secret_token: config.webhookSecret,
      allowed_updates: ALLOWED_UPDATES,
      max_connections: 20,
    });
  }
  console.log("telegram bot listening", { host: config.host, port: config.port, webhook: Boolean(config.webhookUrl), crm: config.crmUrl });
  return app;
}

async function main() {
  const problems = configProblems();
  if (problems.length > 0) {
    console.error("telegram bot is not configured:\n- " + problems.join("\n- "));
    process.exit(1);
  }
  await tg("setMyCommands", { commands: COMMANDS }).catch((error: unknown) => {
    console.warn("telegram commands not set", { message: error instanceof Error ? error.message : String(error) });
  });

  if (config.mode === "polling") {
    const stop = () => {
      stopping = true;
      setTimeout(() => process.exit(0), 1000).unref();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    await poll();
    return;
  }

  try {
    const app = await serveWebhook();
    const stop = () => void app.close().then(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      console.error(`Port ${config.port} is already in use: is another copy of the bot running? (pm2 delete telegram-bot)`);
      process.exit(0);
    }
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
