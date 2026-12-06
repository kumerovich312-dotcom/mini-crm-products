"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, ScanLine } from "lucide-react";

import { cn } from "@/lib/utils";
import { findStockVariants } from "@/modules/stock/documents.actions";
import type { StockVariantHit } from "@/modules/stock/types";

const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });

/**
 * One field for a scanner and for people: a barcode or SKU + Enter adds that item at once,
 * words of the name show a list to pick from.
 */
export function ScanBox({
  warehouseId,
  placeholder,
  shortPlaceholder,
  hint,
  onPick,
  disabled,
}: {
  warehouseId: string;
  placeholder: string;
  /** For a phone, where the full hint does not fit the field. */
  shortPlaceholder?: string;
  hint?: string;
  onPick: (hit: StockVariantHit) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<{ query: string; hits: StockVariantHit[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  async function search(query: string) {
    const id = ++request.current;
    setLoading(true);
    const result = await findStockVariants(query, warehouseId);
    if (id !== request.current) return null;
    setLoading(false);
    if (!result.ok) {
      setError(result.error);
      return null;
    }
    setError(null);
    const found = { query, hits: result.data };
    setResults(found);
    setActive(0);
    return found;
  }

  // Typing: show matches after a short pause.
  useEffect(() => {
    const query = text.trim();
    if (query.length < 2) {
      request.current += 1;
      setResults(null);
      setLoading(false);
      return;
    }
    const timer = setTimeout(() => {
      void search(query).then((found) => {
        if (found) setOpen(true);
      });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, warehouseId]);

  function pick(hit: StockVariantHit) {
    onPick(hit);
    setText("");
    setResults(null);
    setOpen(false);
    inputRef.current?.focus();
  }

  async function submit() {
    const query = text.trim();
    if (!query) return;
    // The list for this text is on screen: Enter takes the highlighted line.
    if (open && results?.query === query && results.hits.length > 0) {
      pick(results.hits[active] ?? results.hits[0]);
      return;
    }
    const found = await search(query);
    if (!found) return;
    const exact = found.hits.filter(
      (hit) => hit.barcode === query || hit.sku.toUpperCase() === query.toUpperCase(),
    );
    if (exact.length === 1) pick(exact[0]);
    else if (found.hits.length === 1) pick(found.hits[0]);
    else setOpen(true);
  }

  const hits = results?.hits ?? [];

  return (
    <div>
      <div className="relative">
        <ScanLine className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-primary" />
        <input
          ref={inputRef}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(false);
          }}
          onFocus={() => results && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            } else if (event.key === "ArrowDown" && hits.length > 0) {
              event.preventDefault();
              setOpen(true);
              setActive((index) => Math.min(index + 1, hits.length - 1));
            } else if (event.key === "ArrowUp" && hits.length > 0) {
              event.preventDefault();
              setActive((index) => Math.max(index - 1, 0));
            } else if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          autoComplete="off"
          className={cn(
            "h-12 w-full rounded-lg border-2 border-primary/30 bg-primary/[0.03] pl-11 pr-10 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/60 focus:bg-white disabled:opacity-60 md:pr-40",
            shortPlaceholder && "max-md:placeholder:text-transparent",
          )}
        />
        {/* Phone: the short hint in place of the real placeholder, which would be cut mid-word. */}
        {shortPlaceholder && text === "" ? (
          <span className="pointer-events-none absolute left-11 right-10 top-1/2 -translate-y-1/2 truncate text-sm text-muted-foreground md:hidden">
            {shortPlaceholder}
          </span>
        ) : null}
        <span className="pointer-events-none absolute right-3.5 top-1/2 flex -translate-y-1/2 items-center gap-2 text-xs text-muted-foreground">
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {hint ? <span className="hidden md:inline">{hint}</span> : null}
        </span>
        {open && results ? (
          <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-lg border bg-white py-1 shadow-lg">
            {hits.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">Ничего не найдено по «{results.query}».</p>
            ) : (
              hits.map((hit, index) => (
                <button
                  key={hit.variantId}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(hit)}
                  className={cn(
                    "flex w-full items-center justify-between gap-4 px-4 py-2 text-left text-sm",
                    index === active && "bg-primary/5",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block truncate">
                      {hit.productName}
                      {hit.variantTitle ? <span className="text-muted-foreground"> · {hit.variantTitle}</span> : null}
                    </span>
                    <span className="block font-mono text-xs text-muted-foreground">
                      {hit.sku}
                      {hit.barcode ? ` · ${hit.barcode}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">на точке {quantityFormat.format(hit.onHand)}</span>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>
      {/* Phone: the note that sits inside the field on a wide screen. */}
      {hint ? <p className="mt-1 text-xs text-muted-foreground md:hidden">{hint}</p> : null}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
