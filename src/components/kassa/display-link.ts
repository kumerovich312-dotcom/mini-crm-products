"use client";

// The till and its customer display are two windows of one browser. They talk over a BroadcastChannel,
// with no server in between: the display works without internet, like the till itself.

import { useCallback, useEffect, useRef, useState } from "react";

export const DISPLAY_CHANNEL = "kassa-display";
/** The same page as the till: its saved copy opens without internet too. */
export const DISPLAY_URL = "/kassa?screen=customer";
const PING_MS = 10_000;
/** No word from the other window for this long — it is closed. */
export const SILENCE_MS = 25_000;

export type DisplayLine = {
  key: string;
  name: string;
  label: string;
  price: number;
  quantity: number;
  amount: number;
  discountPercent: number;
};

export type DisplayShop = {
  name: string;
  logo: string | null;
  register: string;
  address: string | null;
  phone: string | null;
  /** The seller's first name. */
  seller: string;
  unit: string;
  /** The shop's payment QR; null — not set up. */
  qr: string | null;
};

/** The pay window of the till: how the buyer pays and what the cashier typed so far. */
export type DisplayPay = { how: "cash" | "card" | "split" | "debt"; given: number | null; cashPart: number; cardPart: number };

export type DisplayDone = { number: string; total: number; paid: number; how: string; change: number };

export type DisplayState = {
  shop: DisplayShop;
  lines: DisplayLine[];
  /** The line just added or raised: the display keeps it in sight. */
  lastKey: string | null;
  lastFresh: boolean;
  totals: { gross: number; discount: number; total: number; pieces: number };
  pay: DisplayPay | null;
  done: DisplayDone | null;
};

export type DisplayMessage =
  | { type: "state"; state: DisplayState }
  /** The till is here; a display answers «hello». */
  | { type: "ping" }
  | { type: "hello" }
  | { type: "bye" }
  /** The seller left the till: back to the idle screen. */
  | { type: "rest" };

type ScreenInfo = { availLeft: number; availTop: number; availWidth: number; availHeight: number };
type ScreenDetails = { screens: ScreenInfo[]; currentScreen: ScreenInfo };

/**
 * Opens the display window. With a second monitor Chrome and Edge can put it there by themselves
 * (the browser asks once to allow it); otherwise the cashier drags the window over.
 */
async function openDisplayWindow(): Promise<"placed" | "opened" | "blocked"> {
  let features = "popup=yes,width=1024,height=640";
  let placed = false;
  try {
    const multi = window as Window & { getScreenDetails?: () => Promise<ScreenDetails> };
    if ((window.screen as Screen & { isExtended?: boolean }).isExtended && multi.getScreenDetails) {
      const details = await multi.getScreenDetails();
      const other = details.screens.find((screen) => screen !== details.currentScreen);
      if (other) {
        features = `popup=yes,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`;
        placed = true;
      }
    }
  } catch {
    // Not allowed or not supported: an ordinary window.
  }
  const opened = window.open(DISPLAY_URL, "kassa-customer-display", features);
  if (!opened) return "blocked";
  opened.focus();
  return placed ? "placed" : "opened";
}

/** The till's side: sends what the buyer should see and knows whether a display is open. */
export function useCustomerDisplay(state: DisplayState) {
  const [connected, setConnected] = useState(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const latest = useRef(state);
  latest.current = state;
  const json = JSON.stringify(state);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(DISPLAY_CHANNEL);
    channelRef.current = channel;
    let seen = 0;
    channel.onmessage = (event: MessageEvent<DisplayMessage>) => {
      if (event.data?.type === "hello") {
        seen = Date.now();
        setConnected(true);
        channel.postMessage({ type: "state", state: latest.current } satisfies DisplayMessage);
      } else if (event.data?.type === "bye") {
        seen = 0;
        setConnected(false);
      }
    };
    const ping = () => {
      channel.postMessage({ type: "ping" } satisfies DisplayMessage);
      if (seen && Date.now() - seen > SILENCE_MS) {
        seen = 0;
        setConnected(false);
      }
    };
    const rest = () => channel.postMessage({ type: "rest" } satisfies DisplayMessage);
    ping();
    const timer = window.setInterval(ping, PING_MS);
    window.addEventListener("pagehide", rest);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", rest);
      rest();
      channel.close();
      channelRef.current = null;
    };
  }, []);

  useEffect(() => {
    channelRef.current?.postMessage({ type: "state", state: JSON.parse(json) as DisplayState } satisfies DisplayMessage);
  }, [json]);

  // The till's service worker keeps pictures it has seen: the QR and the logo then show without internet.
  const { qr, logo } = state.shop;
  useEffect(() => {
    for (const url of [qr, logo]) if (url) new Image().src = url;
  }, [qr, logo]);

  const open = useCallback(() => openDisplayWindow(), []);
  return { connected, open, supported: typeof BroadcastChannel !== "undefined" };
}
