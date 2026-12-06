"use client";

import { useEffect, useState } from "react";

import { CustomerDisplay } from "./customer-display";
import { DISPLAY_URL } from "./display-link";
import { TillApp } from "./till-app";

const DISPLAY_SCREEN = new URL(DISPLAY_URL, "http://kassa").searchParams.get("screen");

/**
 * One page, two windows: the till itself and — with «?screen=customer» — the customer display.
 * The display is the same page on purpose: the copy the till keeps for work without internet opens it too.
 */
export function KassaRoot() {
  const [screen, setScreen] = useState<"till" | "customer" | null>(null);
  useEffect(() => {
    setScreen(new URLSearchParams(window.location.search).get("screen") === DISPLAY_SCREEN ? "customer" : "till");
  }, []);
  // Nothing until the address is read: the till must not start (and log in) inside the display window.
  if (!screen) return null;
  return screen === "customer" ? <CustomerDisplay /> : <TillApp />;
}
