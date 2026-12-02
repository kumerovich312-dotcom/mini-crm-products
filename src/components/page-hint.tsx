"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";

// The "!" next to a page title. Explanations and notes about the page open on a click or tap
// instead of taking a block on the page. The panel is placed under the title by the page header.
export function PageHint({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function closeOnOutside(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <span ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Пояснения к странице"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-full text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          open && "bg-primary/10",
        )}
      >
        <CircleAlert className="size-[18px]" />
      </button>
      {open ? (
        <div
          id={panelId}
          role="note"
          className="absolute left-0 top-full z-30 mt-2 w-full max-w-xl space-y-2 rounded-lg border bg-white p-4 text-sm leading-relaxed text-muted-foreground shadow-lg"
        >
          {children}
        </div>
      ) : null}
    </span>
  );
}
