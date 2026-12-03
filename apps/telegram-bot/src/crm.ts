import { config } from "./config.js";
import type { InlineButton } from "./telegram.js";

// The CRM decides what to answer: POST /api/internal/telegram. These types mirror
// src/modules/telegram/bot.ts of the CRM; the chat state is opaque to the bot — it only keeps it.

export type CrmReply = { text: string; buttons?: InlineButton[][]; photoUrl?: string | null };

/** What the chat waits for next; the CRM gives it, the bot keeps it and sends it back. */
export type CrmState = Record<string, unknown> | null;

export type CrmRequest = {
  op: "start" | "text" | "voice" | "photo" | "callback";
  updateId: number;
  chat: { id: number; userId: number; username: string | null; firstName: string | null };
  state: CrmState;
  code?: string | null;
  text?: string | null;
  audio?: string | null;
  image?: string | null;
  data?: string | null;
};

/** state undefined — keep it; null — forget it. */
export type CrmResponse = { replies: CrmReply[]; state?: CrmState };

export class CrmUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrmUnavailable";
  }
}

/** Reading a voice message and a photo by AI takes a while. */
const TIMEOUT_MS = 120_000;

export async function askCrm(request: CrmRequest): Promise<CrmResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${config.crmUrl}/api/internal/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-secret": config.secret },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    if (!response.ok) throw new CrmUnavailable(`CRM answered ${response.status}`);
    const payload = (await response.json()) as CrmResponse;
    if (!Array.isArray(payload?.replies)) throw new CrmUnavailable("CRM answer has no replies");
    return payload;
  } catch (error) {
    if (error instanceof CrmUnavailable) throw error;
    throw new CrmUnavailable(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}
