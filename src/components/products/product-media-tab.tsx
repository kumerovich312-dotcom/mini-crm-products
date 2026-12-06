"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileVideo, ImageIcon, Loader2, Play, Star, Trash2, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";

// The "Фото и видео" tab of the product card: upload, order (the first photo is the main one),
// photos of one variant value. Uploading and saving stay in product-card-form.tsx.

export type CardMediaType = "photo" | "video";

export type CardMediaItem = {
  id: string;
  name: string;
  type: CardMediaType;
  size: string;
  /** uploaded: waits for the product to be saved; processing: being uploaded. */
  status: "uploaded" | "processing" | "ready" | "failed";
  source: "existing" | "pending";
  error?: string;
  file?: File;
  /** Small picture for tiles and lists. */
  previewUrl?: string;
  /** The big picture: the WebP copy or the original. */
  fullUrl?: string;
  optionFieldId: string | null;
  optionValue: string | null;
};

/** One value a photo can be tied to: "Цвет: чёрный". */
export type MediaVariantChoice = { fieldId: string; fieldName: string; value: string };

export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
export const VIDEO_ACCEPT = "video/mp4,video/quicktime,.mp4,.mov";

const CHOICE_SEPARATOR = "\u0000";

export function mainPhotoId(media: CardMediaItem[]) {
  return media.find((item) => item.type === "photo")?.id ?? null;
}

export function ProductMediaTab({
  media,
  variantChoices,
  canTieVariants,
  busy,
  onAddFiles,
  onRemove,
  onReorder,
  onSetVariant,
}: {
  media: CardMediaItem[];
  variantChoices: MediaVariantChoice[];
  /** Saved products only: the server checks the value against the saved variants. */
  canTieVariants: boolean;
  /** Uploading or saving: order and removal wait. */
  busy: boolean;
  onAddFiles: (files: File[], type: CardMediaType) => void;
  onRemove: (item: CardMediaItem) => void;
  onReorder: (next: CardMediaItem[]) => void;
  onSetVariant: (item: CardMediaItem, choice: MediaVariantChoice | null) => void;
}) {
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const mainId = mainPhotoId(media);
  const photoCount = media.filter((item) => item.type === "photo").length;
  const videoCount = media.length - photoCount;

  function move(id: string, toIndex: number) {
    const from = media.findIndex((item) => item.id === id);
    if (from < 0 || toIndex < 0 || toIndex >= media.length || from === toIndex) return;
    const next = [...media];
    const [item] = next.splice(from, 1);
    next.splice(toIndex, 0, item);
    onReorder(next);
  }

  function makeMain(id: string) {
    // Before the current main photo: videos placed in front of it stay where they are.
    const target = mainId ? media.findIndex((item) => item.id === mainId) : 0;
    move(id, Math.max(0, target));
  }

  function dropFiles(list: FileList) {
    const files = Array.from(list);
    const photos = files.filter((file) => !file.type.startsWith("video/") && !/\.(mp4|mov)$/i.test(file.name));
    const videos = files.filter((file) => !photos.includes(file));
    if (photos.length > 0) onAddFiles(photos, "photo");
    if (videos.length > 0) onAddFiles(videos, "video");
  }

  return (
    <div className="space-y-4">
      <input
        ref={photoInputRef}
        className="hidden"
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        onChange={(event) => {
          if (event.target.files) onAddFiles(Array.from(event.target.files), "photo");
          event.target.value = "";
        }}
      />
      <input
        ref={videoInputRef}
        className="hidden"
        type="file"
        accept={VIDEO_ACCEPT}
        multiple
        onChange={(event) => {
          if (event.target.files) onAddFiles(Array.from(event.target.files), "video");
          event.target.value = "";
        }}
      />

      <div
        className={cn(
          "flex flex-col items-center gap-3 rounded-lg border border-dashed border-blue-200 bg-blue-50/50 p-4 text-center sm:flex-row sm:text-left",
          dropActive && "border-primary bg-blue-50",
        )}
        onDragOver={(event) => {
          if (dragId || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(event) => {
          setDropActive(false);
          if (dragId || event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          dropFiles(event.dataTransfer.files);
        }}
      >
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white text-primary shadow-soft">
          <UploadCloud className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Перетащите фото или видео сюда</p>
          <p className="text-xs text-muted-foreground">
            Фото JPG, PNG, WebP до 20 МБ — до 10 штук; видео MP4, MOV до 300 МБ — до 3. Первое фото — главное.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button type="button" size="sm" onClick={() => photoInputRef.current?.click()}>
            <ImageIcon />
            Фото
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => videoInputRef.current?.click()}>
            <FileVideo />
            Видео
          </Button>
        </div>
      </div>

      {media.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Пока нет ни одного фото. Товар с фото бот показывает клиенту сразу, без лишних вопросов.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {photoCount} фото · {videoCount} видео. Порядок меняется перетаскиванием или стрелками.
            {variantChoices.length > 0 ? " Фото варианта бот пришлёт, когда клиент спросит именно о нём." : ""}
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
            {media.map((item, index) => {
              const isMain = item.id === mainId;
              const choiceValue =
                item.optionFieldId && item.optionValue ? `${item.optionFieldId}${CHOICE_SEPARATOR}${item.optionValue}` : "";
              const known = variantChoices.some(
                (choice) => `${choice.fieldId}${CHOICE_SEPARATOR}${choice.value}` === choiceValue,
              );
              return (
                <div
                  key={item.id}
                  draggable={!busy}
                  onDragStart={(event) => {
                    setDragId(item.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={(event) => {
                    if (dragId) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    if (!dragId) return;
                    event.preventDefault();
                    move(dragId, index);
                    setDragId(null);
                  }}
                  className={cn(
                    "overflow-hidden rounded-lg border bg-white",
                    dragId === item.id && "opacity-50",
                    isMain && "ring-2 ring-primary/40",
                  )}
                >
                  <div className="relative aspect-square cursor-grab bg-slate-100 active:cursor-grabbing">
                    {item.type === "photo" && item.previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img alt={item.name} src={item.previewUrl} className="size-full object-cover" draggable={false} />
                    ) : (
                      <div className="flex size-full items-center justify-center text-blue-700">
                        {item.type === "video" ? <Play className="size-8" /> : <ImageIcon className="size-8" />}
                      </div>
                    )}
                    {isMain ? (
                      <span className="absolute left-2 top-2 rounded bg-primary px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground">
                        Главное
                      </span>
                    ) : null}
                    {item.type === "video" ? (
                      <span className="absolute left-2 top-2 rounded bg-slate-900/70 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        Видео
                      </span>
                    ) : null}
                    {item.status === "processing" ? (
                      <span className="absolute inset-0 flex items-center justify-center gap-2 bg-white/70 text-xs font-medium">
                        <Loader2 className="size-4 animate-spin" />
                        Загрузка…
                      </span>
                    ) : null}
                    {item.status === "uploaded" ? (
                      <span className="absolute inset-x-0 bottom-0 bg-slate-900/60 px-2 py-1 text-[11px] text-white">
                        Загрузится при сохранении
                      </span>
                    ) : null}
                  </div>
                  <div className="space-y-1.5 p-2">
                    <div className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        title="Левее"
                        aria-label="Переместить левее"
                        disabled={busy || index === 0}
                        onClick={() => move(item.id, index - 1)}
                      >
                        <ChevronLeft className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        title="Правее"
                        aria-label="Переместить правее"
                        disabled={busy || index === media.length - 1}
                        onClick={() => move(item.id, index + 1)}
                      >
                        <ChevronRight className="size-4" />
                      </Button>
                      {item.type === "photo" && !isMain ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          title="Сделать главным"
                          aria-label="Сделать главным фото"
                          disabled={busy}
                          onClick={() => makeMain(item.id)}
                        >
                          <Star className="size-4" />
                        </Button>
                      ) : null}
                      <span className="flex-1" />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 text-muted-foreground hover:text-red-600"
                        title="Удалить"
                        aria-label={`Удалить ${item.name}`}
                        disabled={busy && item.status !== "failed"}
                        onClick={() => onRemove(item)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                    {item.type === "photo" && variantChoices.length > 0 ? (
                      canTieVariants && item.source === "existing" ? (
                        <select
                          aria-label="Для какого варианта фото"
                          className={cn(selectClassName, "h-8 pl-2 pr-1 text-xs sm:pl-3 sm:pr-8")}
                          value={choiceValue}
                          disabled={busy}
                          onChange={(event) => {
                            const [fieldId, value] = event.target.value.split(CHOICE_SEPARATOR);
                            const choice =
                              variantChoices.find((option) => option.fieldId === fieldId && option.value === value) ?? null;
                            onSetVariant(item, choice);
                          }}
                        >
                          <option value="">Все варианты</option>
                          {choiceValue && !known ? (
                            <option value={choiceValue}>{item.optionValue} — такого варианта больше нет</option>
                          ) : null}
                          {[...new Set(variantChoices.map((choice) => choice.fieldId))].map((fieldId) => {
                            const options = variantChoices.filter((choice) => choice.fieldId === fieldId);
                            return (
                              <optgroup key={fieldId} label={options[0].fieldName}>
                                {options.map((choice) => (
                                  <option key={choice.value} value={`${choice.fieldId}${CHOICE_SEPARATOR}${choice.value}`}>
                                    {choice.fieldName}: {choice.value}
                                  </option>
                                ))}
                              </optgroup>
                            );
                          })}
                        </select>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">К варианту — после сохранения</p>
                      )
                    ) : null}
                    {item.error ? <p className="text-xs text-red-600">{item.error}</p> : null}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
