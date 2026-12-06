"use client";

import { useState } from "react";

/** The numbers support may ask for. Nothing here is a setting, so it is one quiet line at the bottom. */
export function SupportLine({ code, id }: { code: string | null; id: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // No clipboard in this browser: show the ID so it can be copied by hand.
      window.prompt("Технический ID компании", id);
    }
  }

  return (
    <p className="mt-5 text-[13px] text-slate-400">
      Для техподдержки:{code ? ` компания № ${code} · ` : " "}
      <button type="button" onClick={() => void copy()} className="text-muted-foreground underline underline-offset-[3px] hover:text-primary">
        {copied ? "технический ID скопирован" : "скопировать технический ID"}
      </button>
    </p>
  );
}
