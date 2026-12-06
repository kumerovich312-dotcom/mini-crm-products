"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Eye, Loader2, Lock, RotateCw, Sparkles, X } from "lucide-react";

import { RICH_TEXT_CLASS } from "@/components/products/product-card-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  AI_ASK_MARK,
  AI_DESCRIPTION_PARTS,
  AI_HINT_LIMIT,
  AI_TONES,
  countAskMarks,
  type AiDescriptionDraft,
  type AiDescriptionPart,
  type AiTone,
} from "@/modules/catalog/ai-description";
import { writeProductDescription } from "@/modules/catalog/ai-description.actions";
import { MAX_SHORT_DESCRIPTION_LENGTH, renderRichText } from "@/modules/catalog/rich-text";

// "Описание с ИИ" in the product card: what the AI will use and what to write → the draft, part by
// part → the chosen parts go into the card (not saved: the seller saves the card).

const PHOTO_SIDE = 512;

export type AiCardContext = {
  name: string;
  categoryId: string;
  /** "Обувь › Женская › Кроссовки" */
  categoryLabel: string;
  characteristics: Array<{ name: string; value: string }>;
  /** Price and old price as shown, with the currency. */
  price: string;
  compareAtPrice: string;
  /** The main photo (a /media/… address or a not yet uploaded blob:). */
  photoUrl: string | null;
  current: { short: string; description: string; keywords: string[]; seoTitle: string; seoDescription: string };
};

export type AiInsert = {
  shortDescription?: string;
  description?: string;
  keywords?: string[];
  seoTitle?: string;
  seoDescription?: string;
};

/** The photo made small in the browser: the AI needs no more for "what does it look like". */
async function smallPhoto(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    const scale = Math.min(1, PHOTO_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } catch {
    return null;
  }
}

function markedHtml(source: string) {
  return renderRichText(source).replaceAll(
    AI_ASK_MARK,
    `<mark class="rounded bg-amber-50 px-0.5 text-amber-700 ring-1 ring-amber-200">${AI_ASK_MARK}</mark>`,
  );
}

function defaultParts(current: AiCardContext["current"]): Set<AiDescriptionPart> {
  const parts = new Set<AiDescriptionPart>();
  if (!current.short.trim()) parts.add("short");
  if (!current.description.trim()) parts.add("description");
  if (current.keywords.length < 3) parts.add("keywords");
  if (parts.size === 0) parts.add("description");
  return parts;
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border-2",
        checked ? "border-violet-600 bg-violet-600 text-white" : "border-slate-300 bg-white",
      )}
    >
      {checked ? <Check className="size-3" strokeWidth={3} /> : null}
    </span>
  );
}

export function AiDescriptionDialog({
  open,
  onOpenChange,
  context,
  initialParts,
  onInsert,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: AiCardContext;
  /** Parts ticked when the window opens; by default the empty ones. */
  initialParts?: AiDescriptionPart[];
  onInsert: (insert: AiInsert) => void;
}) {
  const [phase, setPhase] = useState<"settings" | "writing" | "draft">("settings");
  const [hint, setHint] = useState("");
  const [tone, setTone] = useState<AiTone>("warm");
  const [parts, setParts] = useState<Set<AiDescriptionPart>>(new Set());
  const [draft, setDraft] = useState<AiDescriptionDraft | null>(null);
  const [chosen, setChosen] = useState<Set<AiDescriptionPart>>(new Set());
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const [redoing, setRedoing] = useState<AiDescriptionPart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const photoRef = useRef<{ url: string | null; data: string | null } | null>(null);

  // Each opening starts from the settings; the hint and the tone stay for the next product.
  useEffect(() => {
    if (!open) return;
    requestRef.current += 1;
    setPhase("settings");
    setDraft(null);
    setError(null);
    setRedoing(null);
    setParts(initialParts?.length ? new Set(initialParts) : defaultParts(context.current));
    // Only on opening: the card does not change while the window is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function photoData() {
    if (photoRef.current?.url !== context.photoUrl) {
      photoRef.current = { url: context.photoUrl, data: await smallPhoto(context.photoUrl) };
    }
    return photoRef.current.data;
  }

  async function ask(want: AiDescriptionPart[], previous?: string) {
    const request = ++requestRef.current;
    const result = await writeProductDescription({
      name: context.name,
      categoryId: context.categoryId,
      characteristics: context.characteristics,
      price: context.price,
      compareAtPrice: context.compareAtPrice,
      hint,
      tone,
      parts: want,
      currentShort: context.current.short,
      currentDescription: context.current.description,
      currentKeywords: context.current.keywords,
      photo: await photoData(),
      previous,
    });
    return request === requestRef.current ? result : null;
  }

  async function write() {
    const want = AI_DESCRIPTION_PARTS.map((part) => part.key).filter((key) => parts.has(key));
    if (want.length === 0) return;
    setError(null);
    setPhase("writing");
    const result = await ask(want);
    if (!result) return;
    if (!result.ok) {
      setError(result.error);
      setPhase("settings");
      return;
    }
    setDraft(result.data);
    setChosen(new Set(want));
    setDropped(new Set());
    setPhase("draft");
  }

  async function redo(part: AiDescriptionPart) {
    if (!draft || redoing) return;
    const previous =
      part === "short"
        ? draft.shortDescription
        : part === "description"
          ? draft.description
          : part === "keywords"
            ? (draft.keywords ?? []).join(", ")
            : `${draft.seoTitle ?? ""}\n${draft.seoDescription ?? ""}`;
    setError(null);
    setRedoing(part);
    const result = await ask([part], previous ?? undefined);
    if (!result) return;
    setRedoing(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const next = result.data;
    setDraft((current) => {
      if (!current) return current;
      if (part === "short") return { ...current, shortDescription: next.shortDescription };
      if (part === "description") return { ...current, description: next.description, seenOnPhoto: next.seenOnPhoto };
      if (part === "keywords") return { ...current, keywords: next.keywords };
      return { ...current, seoTitle: next.seoTitle, seoDescription: next.seoDescription };
    });
    if (part === "keywords") setDropped(new Set());
  }

  function cancelWriting() {
    requestRef.current += 1;
    setPhase("settings");
  }

  function insert() {
    if (!draft) return;
    const keywords = (draft.keywords ?? []).filter((word) => !dropped.has(word));
    onInsert({
      ...(chosen.has("short") && draft.shortDescription ? { shortDescription: draft.shortDescription } : {}),
      ...(chosen.has("description") && draft.description ? { description: draft.description } : {}),
      ...(chosen.has("keywords") && keywords.length > 0 ? { keywords } : {}),
      ...(chosen.has("seo") ? { seoTitle: draft.seoTitle ?? "", seoDescription: draft.seoDescription ?? "" } : {}),
    });
    onOpenChange(false);
  }

  const toggle = (set: Set<AiDescriptionPart>, part: AiDescriptionPart) => {
    const next = new Set(set);
    if (next.has(part)) next.delete(part);
    else next.add(part);
    return next;
  };

  const { current } = context;
  const partNote: Record<AiDescriptionPart, string> = {
    short: current.short.trim() ? "заменит текущее" : "поле пустое",
    description: current.description.trim() ? "заменит текущее" : "поле пустое",
    keywords: current.keywords.length > 0 ? `есть ${current.keywords.length} — добавим новые` : "пока нет",
    seo: current.seoTitle.trim() || current.seoDescription.trim() ? "заменит текущие" : "для поиска Google и Яндекс",
  };
  const draftParts = draft
    ? AI_DESCRIPTION_PARTS.filter(({ key }) =>
        key === "short"
          ? draft.shortDescription !== null
          : key === "description"
            ? draft.description !== null
            : key === "keywords"
              ? draft.keywords !== null
              : draft.seoTitle !== null || draft.seoDescription !== null,
      )
    : [];
  const keptKeywords = (draft?.keywords ?? []).filter((word) => !dropped.has(word));
  const canInsert =
    draft !== null &&
    draftParts.some(({ key }) => chosen.has(key) && (key !== "keywords" || keptKeywords.length > 0));

  const facts: Array<{ label: string; value: ReactNode; ok: boolean }> = [
    {
      label: "Название, категория",
      value: [context.name.trim() || "нет названия", context.categoryLabel].filter(Boolean).join(" · "),
      ok: Boolean(context.name.trim()),
    },
    {
      label: "Характеристики",
      value:
        context.characteristics.length > 0
          ? context.characteristics.map((item) => `${item.name}: ${item.value}`).join(" · ")
          : "не заполнены — текст будет общим",
      ok: context.characteristics.length > 0,
    },
    {
      label: "Фото",
      value: context.photoUrl ? (
        <span className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={context.photoUrl} alt="" className="size-8 rounded border object-cover" />
          главное фото — ИИ посмотрит, как выглядит товар
        </span>
      ) : (
        "нет — ИИ не увидит товар"
      ),
      ok: Boolean(context.photoUrl),
    },
    {
      label: "Цена",
      value: context.price ? `${context.price}${context.compareAtPrice ? `, старая ${context.compareAtPrice}` : ""} — только для SEO` : "не указана",
      ok: Boolean(context.price),
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader className="flex flex-row items-start gap-3 space-y-0">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
            <Sparkles className="size-5" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <DialogTitle className="text-base font-semibold">{phase === "draft" ? "Черновик готов" : "Описание с ИИ"}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {phase === "draft" ? (
                <>
                  Отметьте, что вставить.{" "}
                  <span className="rounded bg-amber-50 px-1 text-amber-700 ring-1 ring-amber-200">{AI_ASK_MARK}</span> — этого
                  ИИ не знает: впишите или удалите.
                </>
              ) : (
                "ИИ напишет черновик, вы проверите его и вставите в карточку."
              )}
            </DialogDescription>
          </div>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {error ? (
            <p role="alert" className="rounded-md border border-red-100 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}

          {phase === "settings" ? (
            <>
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">ИИ возьмёт из карточки</h3>
                <div className="divide-y rounded-lg border">
                  {facts.map((fact) => (
                    <div key={fact.label} className="flex items-start gap-3 px-3 py-2 text-sm">
                      {fact.ok ? (
                        <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                      ) : (
                        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-amber-100 text-[10px] font-bold text-amber-700">
                          !
                        </span>
                      )}
                      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
                        <span className="block font-medium sm:w-40 sm:shrink-0">{fact.label}</span>
                        <span className={cn("block min-w-0 text-slate-700", !fact.ok && "text-muted-foreground")}>
                          {fact.value}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="space-y-2">
                <label htmlFor="ai-hint" className="flex items-baseline gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Что важно сказать покупателю</span>
                  <span className="text-xs text-muted-foreground">необязательно · {hint.length} / {AI_HINT_LIMIT}</span>
                </label>
                <Textarea
                  id="ai-hint"
                  rows={2}
                  className="min-h-0"
                  value={hint}
                  maxLength={AI_HINT_LIMIT}
                  placeholder="Например: чем отличается от похожих, кому подойдёт, о чём предупредить покупателя."
                  onChange={(event) => setHint(event.target.value)}
                />
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Как писать</h3>
                <div role="radiogroup" aria-label="Как писать" className="flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-1 sm:inline-flex">
                  {AI_TONES.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="radio"
                      aria-checked={tone === item.key}
                      onClick={() => setTone(item.key)}
                      className={cn(
                        "flex-auto whitespace-nowrap rounded-md px-2 py-1.5 text-sm text-slate-600 sm:flex-none sm:px-3",
                        tone === item.key && "bg-white font-semibold text-violet-700 shadow-sm",
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Что написать</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {AI_DESCRIPTION_PARTS.map((part) => {
                    const on = parts.has(part.key);
                    return (
                      <button
                        key={part.key}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => setParts((set) => toggle(set, part.key))}
                        className={cn(
                          "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm",
                          on ? "border-violet-300 bg-violet-50/50" : "hover:bg-slate-50",
                        )}
                      >
                        <CheckBox checked={on} />
                        <span>
                          {part.label}
                          <span className="block text-xs text-muted-foreground">{partNote[part.key]}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            </>
          ) : null}

          {phase === "writing" ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <Loader2 className="size-8 animate-spin text-violet-600" />
              <p className="font-medium">ИИ пишет черновик…</p>
              <p className="text-sm text-muted-foreground">Обычно 10–30 секунд. Карточку пока не трогаем.</p>
            </div>
          ) : null}

          {phase === "draft" && draft ? (
            <>
              {draft.seenOnPhoto.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Eye className="size-3.5" />
                  ИИ увидел на фото — проверьте:
                  {draft.seenOnPhoto.map((item) => (
                    <span key={item} className="rounded-full border bg-white px-2.5 py-0.5 text-[13px] text-slate-700">
                      {item}
                    </span>
                  ))}
                </div>
              ) : null}

              {draftParts.map(({ key, label }) => {
                const on = chosen.has(key);
                const busy = redoing === key;
                const note =
                  key === "short"
                    ? `${draft.shortDescription?.length ?? 0} / ${MAX_SHORT_DESCRIPTION_LENGTH} · ${partNote.short}`
                    : key === "description"
                      ? `${partNote.description}${countAskMarks(draft.description ?? "") > 0 ? ` · ${countAskMarks(draft.description ?? "")} ${AI_ASK_MARK}` : ""}`
                      : key === "keywords"
                        ? `добавим ${keptKeywords.length}${current.keywords.length > 0 ? ` к ${current.keywords.length} имеющимся` : ""} · лишние уберите крестиком`
                        : partNote.seo;
                return (
                  <section key={key} className={cn("overflow-hidden rounded-lg border", on && "border-violet-300")}>
                    <div className={cn("flex items-center gap-2 border-b px-3 py-2", on ? "bg-violet-50/50" : "bg-slate-50")}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => setChosen((set) => toggle(set, key))}
                        className="flex min-w-0 items-start gap-2 text-left text-sm"
                      >
                        <CheckBox checked={on} />
                        <span className="font-semibold">{label}</span>
                      </button>
                      <span className="min-w-0 truncate text-xs text-muted-foreground">{note}</span>
                      <button
                        type="button"
                        disabled={redoing !== null}
                        onClick={() => void redo(key)}
                        className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-violet-700 hover:underline disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
                        Ещё вариант
                      </button>
                    </div>
                    <div className={cn("px-3.5 py-2.5 text-sm", (!on || busy) && "opacity-50")}>
                      {key === "short" ? <p>{draft.shortDescription}</p> : null}
                      {key === "description" ? (
                        <div
                          className={cn(RICH_TEXT_CLASS, "max-h-64 overflow-y-auto")}
                          dangerouslySetInnerHTML={{ __html: markedHtml(draft.description ?? "") }}
                        />
                      ) : null}
                      {key === "keywords" ? (
                        <div className="flex flex-wrap gap-1.5">
                          {(draft.keywords ?? []).length === 0 ? (
                            <span className="text-muted-foreground">Новых слов нет — все уже есть в карточке.</span>
                          ) : null}
                          {(draft.keywords ?? []).map((word) => {
                            const gone = dropped.has(word);
                            return (
                              <button
                                key={word}
                                type="button"
                                title={gone ? "Вернуть" : "Убрать"}
                                onClick={() =>
                                  setDropped((set) => {
                                    const next = new Set(set);
                                    if (gone) next.delete(word);
                                    else next.add(word);
                                    return next;
                                  })
                                }
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
                                  gone ? "bg-slate-100 text-slate-400 line-through" : "bg-violet-50 text-violet-700",
                                )}
                              >
                                {word}
                                {gone ? null : <X className="size-3" />}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                      {key === "seo" ? (
                        <div className="space-y-1">
                          <p className="font-medium text-blue-800">{draft.seoTitle}</p>
                          <p className="text-slate-600">{draft.seoDescription}</p>
                        </div>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </>
          ) : null}
        </DialogBody>

        <DialogFooter className="flex-wrap items-center">
          {phase === "settings" ? (
            <>
              <p className="mr-auto flex w-full gap-1.5 text-xs text-muted-foreground sm:w-auto sm:max-w-sm">
                <Lock className="mt-0.5 size-3.5 shrink-0" />
                Название, характеристики и фото уйдут в OpenAI. В карточку ничего не запишется, пока вы не нажмёте
                «Вставить», а потом «Сохранить».
              </p>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Отмена
              </Button>
              <Button
                type="button"
                className="bg-violet-600 text-white hover:bg-violet-700"
                disabled={parts.size === 0 || !context.name.trim()}
                title={!context.name.trim() ? "Сначала впишите название товара" : undefined}
                onClick={() => void write()}
              >
                <Sparkles />
                Написать черновик
              </Button>
            </>
          ) : null}
          {phase === "writing" ? (
            <Button type="button" variant="outline" onClick={cancelWriting}>
              Отменить
            </Button>
          ) : null}
          {phase === "draft" ? (
            <>
              <Button type="button" variant="outline" className="mr-auto" disabled={redoing !== null} onClick={() => setPhase("settings")}>
                <RotateCw />
                Написать заново
              </Button>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Отмена
              </Button>
              <Button type="button" disabled={!canInsert || redoing !== null} onClick={insert}>
                Вставить выбранное
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
