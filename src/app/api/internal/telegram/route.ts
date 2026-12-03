import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { logAppError } from "@/lib/errors";
import { handleBotRequest, type BotRequest } from "@/modules/telegram/bot";

// The staff Telegram bot (apps/telegram-bot) asks here what to answer. Not for browsers: the bot
// sends the shared secret INTERNAL_API_SECRET (at least 32 characters) in x-internal-secret.

export const dynamic = "force-dynamic";

const OPS = new Set(["start", "text", "voice", "photo", "callback"]);
/** A photo or a voice message, base64: Telegram's own limit for bots is 20 MB, ours is smaller. */
const MAX_BODY = 12 * 1024 * 1024;

function secretMatches(given: string, secret: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isChat(value: unknown): value is BotRequest["chat"] {
  const chat = value as BotRequest["chat"] | null;
  return Boolean(chat) && Number.isSafeInteger(chat!.id) && Number.isSafeInteger(chat!.userId);
}

export async function POST(request: Request) {
  const secret = process.env.INTERNAL_API_SECRET?.trim() ?? "";
  if (secret.length < 32) return NextResponse.json({ error: "INTERNAL_API_SECRET is not set." }, { status: 503 });
  if (!secretMatches(request.headers.get("x-internal-secret") ?? "", secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) {
    return NextResponse.json({ replies: [{ text: "Файл слишком большой. Пришлите фото поменьше или голосовое короче." }] });
  }

  const body = (await request.json().catch(() => null)) as BotRequest | null;
  if (!body || !OPS.has(body.op) || !Number.isSafeInteger(body.updateId) || !isChat(body.chat)) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const chat = {
    id: body.chat.id,
    userId: body.chat.userId,
    username: typeof body.chat.username === "string" ? body.chat.username : null,
    firstName: typeof body.chat.firstName === "string" ? body.chat.firstName : null,
  };
  try {
    return NextResponse.json(await handleBotRequest({ ...body, chat }));
  } catch (error) {
    logAppError("Telegram bot request error", error);
    return NextResponse.json({ replies: [{ text: "Что-то пошло не так. Попробуйте ещё раз через минуту." }] });
  }
}
