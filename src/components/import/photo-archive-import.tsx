"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FileArchive, Loader2, Square, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { logAppError } from "@/lib/errors";
import { uploadMediaFile } from "@/lib/media-client";
import { listZipEntries, readZipEntry, ZipError, type ZipEntry } from "@/lib/zip-reader";
import { IMPORT_SKUS_PER_REQUEST, MAX_ARCHIVE_PHOTO_MB, MAX_PRODUCT_PHOTOS } from "@/modules/catalog/import-columns";
import {
  attachImportedPhotos,
  findProductsForPhotos,
  type PhotoArchiveProduct,
} from "@/modules/catalog/media-import.actions";
import { cn } from "@/lib/utils";

// Photos from a ZIP archive, matched to products by file name:
//   UIT-0124.jpg — the main photo, UIT-0124_2.jpg (or "UIT-0124 (2).jpg") — the next ones,
//   or a folder named after the SKU: UIT-0124/1.jpg, UIT-0124/2.jpg.
// A variant SKU (UIT-0124-38) attaches the photo to its product.

const PHOTO_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const PARALLEL_PRODUCTS = 3;
const PREVIEW_PRODUCTS = 6;
const LIST_LIMIT = 50;

type ArchivePhoto = {
  entry: ZipEntry;
  fileName: string;
  extension: string;
  /** Names to look for, best first, with the photo's place among the product's photos. */
  candidates: Array<{ key: string; order: number }>;
  /** The SKU the name suggests, for "no product with SKU …". */
  guess: string;
};

type ProductPhotos = { product: PhotoArchiveProduct; photos: ArchivePhoto[] };

type Scan = {
  archive: File;
  companyId: string;
  products: ProductPhotos[];
  unmatched: ArchivePhoto[];
  /** Files that are not JPG, PNG or WebP. */
  otherFiles: number;
  tooBig: string[];
  encrypted: number;
  photoCount: number;
};

type UploadState = {
  phase: "running" | "done" | "stopped";
  total: number;
  uploaded: number;
  products: number;
  removed: number;
  errors: string[];
};

function describeEntry(entry: ZipEntry): ArchivePhoto | "junk" | "other" {
  if (entry.isDirectory) return "junk";
  const parts = entry.path.split("/").filter(Boolean);
  const fileName = parts[parts.length - 1] ?? "";
  if (parts.includes("__MACOSX") || fileName.startsWith(".") || /^(thumbs\.db|desktop\.ini)$/i.test(fileName)) return "junk";
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  if (!PHOTO_TYPES[extension]) return "other";

  const stem = fileName.slice(0, dot).trim();
  const candidates = [{ key: stem.toUpperCase(), order: 1 }];
  const numbered = /^(.+?)(?:[_-](\d{1,2})|\s*\((\d{1,2})\))$/.exec(stem);
  if (numbered) candidates.push({ key: numbered[1].trim().toUpperCase(), order: Number(numbered[2] ?? numbered[3]) });
  const folder = parts.length > 1 ? parts[parts.length - 2].trim() : "";
  if (folder) candidates.push({ key: folder.toUpperCase(), order: /^\d{1,3}$/.test(stem) ? Number(stem) : 100 });
  return { entry, fileName, extension, candidates, guess: numbered ? numbered[1].trim() : stem };
}

function storageName(sku: string, extension: string) {
  const base =
    sku
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .toUpperCase() || "PHOTO";
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${base}-${random}.${extension === "jpeg" ? "jpg" : extension}`;
}

function formatSize(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(".", ",")} ГБ`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function plural(count: number, one: string, few: string, many: string) {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

const number = (value: number) => value.toLocaleString("ru-RU");

/** How many of the product's photos go in: the card keeps at most MAX_PRODUCT_PHOTOS. */
function photosToUpload(item: ProductPhotos, replace: boolean) {
  const room = replace ? MAX_PRODUCT_PHOTOS : Math.max(0, MAX_PRODUCT_PHOTOS - item.product.photoCount);
  return item.photos.slice(0, room);
}

export function PhotoArchiveImport() {
  const inputRef = useRef<HTMLInputElement>(null);
  const stopRef = useRef(false);
  const [scan, setScan] = useState<Scan | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const [previews, setPreviews] = useState<Record<string, string[]>>({});
  const [upload, setUpload] = useState<UploadState | null>(null);

  const totals = useMemo(() => {
    if (!scan) return { photos: 0, products: 0, withPhotos: 0, leftOut: 0 };
    let photos = 0;
    let leftOut = 0;
    for (const item of scan.products) {
      const count = photosToUpload(item, replace).length;
      photos += count;
      leftOut += item.photos.length - count;
    }
    return {
      photos,
      products: scan.products.length,
      withPhotos: scan.products.filter((item) => item.product.photoCount > 0).length,
      leftOut,
    };
  }, [scan, replace]);

  // Small previews of the first products' photos, read from the archive.
  useEffect(() => {
    if (!scan) return;
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      const next: Record<string, string[]> = {};
      for (const item of scan.products.slice(0, PREVIEW_PRODUCTS)) {
        for (const photo of item.photos.slice(0, 3)) {
          try {
            const blob = await readZipEntry(scan.archive, photo.entry, PHOTO_TYPES[photo.extension]);
            if (cancelled) return;
            const url = URL.createObjectURL(blob);
            urls.push(url);
            next[item.product.id] = [...(next[item.product.id] ?? []), url];
          } catch {
            // A preview is optional.
          }
        }
      }
      if (!cancelled) setPreviews(next);
    })();
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
      setPreviews({});
    };
  }, [scan]);

  async function chooseArchive(file: File | undefined) {
    if (!file) return;
    setError(null);
    setUpload(null);
    if (!/\.zip$/i.test(file.name)) {
      setError("Нужен архив .zip с фото.");
      return;
    }
    setIsReading(true);
    try {
      const entries = await listZipEntries(file);
      const photos: ArchivePhoto[] = [];
      const tooBig: string[] = [];
      let otherFiles = 0;
      let encrypted = 0;
      for (const entry of entries) {
        const described = describeEntry(entry);
        if (described === "junk") continue;
        if (described === "other") {
          otherFiles += 1;
          continue;
        }
        if (entry.encrypted) encrypted += 1;
        else if (entry.size > MAX_ARCHIVE_PHOTO_MB * 1024 * 1024) tooBig.push(described.fileName);
        else photos.push(described);
      }
      if (photos.length === 0) {
        setError(
          encrypted > 0
            ? "Архив защищён паролем. Создайте архив без пароля."
            : "В архиве нет фото JPG, PNG или WebP.",
        );
        return;
      }

      const keys = [...new Set(photos.flatMap((photo) => photo.candidates.map((candidate) => candidate.key)))];
      const found: Record<string, PhotoArchiveProduct> = {};
      let companyId = "";
      for (let start = 0; start < keys.length; start += IMPORT_SKUS_PER_REQUEST) {
        const result = await findProductsForPhotos(keys.slice(start, start + IMPORT_SKUS_PER_REQUEST));
        if (!result.ok) {
          setError(result.error);
          return;
        }
        companyId = result.data.companyId;
        Object.assign(found, result.data.products);
      }

      const byProduct = new Map<string, { product: PhotoArchiveProduct; photos: Array<{ photo: ArchivePhoto; order: number }> }>();
      const unmatched: ArchivePhoto[] = [];
      for (const photo of photos) {
        const match = photo.candidates.find((candidate) => found[candidate.key]);
        if (!match) {
          unmatched.push(photo);
          continue;
        }
        const product = found[match.key];
        const entry = byProduct.get(product.id) ?? { product, photos: [] };
        entry.photos.push({ photo, order: match.order });
        byProduct.set(product.id, entry);
      }
      const products = [...byProduct.values()].map(({ product, photos: list }) => ({
        product,
        photos: list
          .sort((a, b) => a.order - b.order || a.photo.fileName.localeCompare(b.photo.fileName, "ru", { numeric: true }))
          .map((item) => item.photo),
      }));

      setScan({ archive: file, companyId, products, unmatched, otherFiles, tooBig, encrypted, photoCount: photos.length });
      setReplace(false);
    } catch (caught) {
      if (caught instanceof ZipError) setError(caught.message);
      else {
        logAppError("Photo archive read error", caught);
        setError("Не удалось прочитать архив.");
      }
    } finally {
      setIsReading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function startUpload() {
    if (!scan) return;
    stopRef.current = false;
    const queue = scan.products.filter((item) => photosToUpload(item, replace).length > 0);
    const state: UploadState = { phase: "running", total: totals.photos, uploaded: 0, products: 0, removed: 0, errors: [] };
    setUpload({ ...state });
    const publish = () => setUpload({ ...state, errors: [...state.errors] });

    async function uploadProduct(item: ProductPhotos) {
      const paths: string[] = [];
      for (const photo of photosToUpload(item, replace)) {
        if (stopRef.current) break;
        try {
          const blob = await readZipEntry(scan!.archive, photo.entry, PHOTO_TYPES[photo.extension]);
          const path = `${scan!.companyId}/${item.product.id}/${storageName(item.product.sku, photo.extension)}`;
          const stored = await uploadMediaFile(path, blob, { contentType: blob.type, upsert: false });
          if (stored.error !== null) state.errors.push(`«${photo.fileName}»: не удалось загрузить (${stored.error}).`);
          else paths.push(stored.path);
        } catch (caught) {
          logAppError("Photo archive upload error", caught);
          state.errors.push(
            `«${photo.fileName}»: ${caught instanceof ZipError ? caught.message : "не удалось прочитать или загрузить."}`,
          );
        }
        state.uploaded += 1;
        publish();
      }
      if (paths.length === 0) return;
      const attached = await attachImportedPhotos({ productId: item.product.id, paths, replace });
      if (!attached.ok) {
        state.errors.push(`${item.product.name} (${item.product.sku}): ${attached.error}`);
      } else {
        state.products += 1;
        state.removed += attached.data.removed;
      }
      publish();
    }

    let next = 0;
    const worker = async () => {
      while (!stopRef.current && next < queue.length) {
        const item = queue[next];
        next += 1;
        await uploadProduct(item);
      }
    };
    try {
      await Promise.all(Array.from({ length: PARALLEL_PRODUCTS }, worker));
    } catch (caught) {
      logAppError("Photo archive upload error", caught);
      state.errors.push("Загрузка прервалась. Загруженные фото сохранены — загрузите архив ещё раз, выбрав «Добавить».");
    }
    state.phase = stopRef.current ? "stopped" : "done";
    publish();
  }

  const running = upload?.phase === "running";
  const finished = upload && upload.phase !== "running";

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 p-4">
          <div>
            <h2 className="text-base font-semibold">Фото архивом</h2>
            <p className="text-sm text-muted-foreground">Для товаров, которые уже есть в каталоге: можно отдельно от таблицы.</p>
          </div>
          <input
            ref={inputRef}
            className="hidden"
            type="file"
            accept=".zip,application/zip"
            onChange={(event) => void chooseArchive(event.target.files?.[0])}
          />
          <div
            className="flex flex-wrap items-center gap-4 rounded-xl border-[1.5px] border-dashed border-blue-200 bg-blue-50/40 p-4"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (!running) void chooseArchive(event.dataTransfer.files[0]);
            }}
          >
            <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white text-primary shadow-soft">
              {isReading ? <Loader2 className="size-5 animate-spin" /> : <FileArchive className="size-5" />}
            </div>
            {/* basis-40: on a phone the button drops to its own row instead of squeezing this text into a few letters. */}
            <div className="min-w-0 flex-1 basis-40">
              {scan ? (
                <>
                  <p className="truncate text-sm font-semibold">{scan.archive.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {number(scan.photoCount)} {plural(scan.photoCount, "фото", "фото", "фото")} · {formatSize(scan.archive.size)}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-semibold">{isReading ? "Читаем архив…" : "Перетащите ZIP с фото сюда"}</p>
                  <p className="text-sm text-muted-foreground">JPG, PNG или WebP, до {MAX_ARCHIVE_PHOTO_MB} МБ каждое</p>
                </>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              disabled={isReading || running}
              onClick={() => inputRef.current?.click()}
            >
              <UploadCloud />
              {scan ? "Другой архив" : "Выбрать архив"}
            </Button>
          </div>
          <div className="grid gap-2 md:grid-cols-3">
            {[
              ["Имя файла = артикул", ["UIT-0124.jpg"], "главное фото"],
              ["Ещё фото — через «_»", ["UIT-0124_2.jpg", "UIT-0124_3.jpg"], ""],
              ["Или папка с артикулом", ["UIT-0124/1.jpg", "UIT-0124/2.jpg"], ""],
            ].map(([title, examples, note]) => (
              <div key={title as string} className="rounded-lg border px-3 py-2 text-[13px] text-slate-600">
                <p className="mb-1 font-semibold text-foreground">{title as string}</p>
                {(examples as string[]).map((example, index) => (
                  <span key={example}>
                    {index > 0 ? ", " : null}
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-foreground">{example}</code>
                  </span>
                ))}
                {note ? <span> — {note as string}</span> : null}
              </div>
            ))}
          </div>
          {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        </CardContent>
      </Card>

      {scan ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <Card>
            <CardContent className="space-y-3 p-4">
              <h2 className="text-base font-semibold">Что нашли в архиве</h2>
              <div className="flex flex-wrap gap-2">
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                  {number(scan.photoCount - scan.unmatched.length)} фото → {number(scan.products.length)}{" "}
                  {plural(scan.products.length, "товар", "товара", "товаров")}
                </span>
                {scan.unmatched.length > 0 ? (
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
                    {number(scan.unmatched.length)} без товара
                  </span>
                ) : null}
                {totals.withPhotos > 0 ? (
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                    {number(totals.withPhotos)} {plural(totals.withPhotos, "товар", "товара", "товаров")} уже с фото
                  </span>
                ) : null}
                {scan.otherFiles + scan.tooBig.length + scan.encrypted > 0 ? (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600">
                    пропустим: {[
                      scan.otherFiles ? `${number(scan.otherFiles)} не фото` : "",
                      scan.tooBig.length ? `${number(scan.tooBig.length)} больше ${MAX_ARCHIVE_PHOTO_MB} МБ` : "",
                      scan.encrypted ? `${number(scan.encrypted)} с паролем` : "",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                ) : null}
              </div>
              <div className="max-h-[420px] overflow-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Товар</th>
                      <th className="w-40 px-3 py-2 font-medium">Фото</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scan.products.slice(0, LIST_LIMIT).map((item) => (
                      <tr key={item.product.id} className="border-t">
                        <td className="px-3 py-2">
                          <p className="font-medium [overflow-wrap:anywhere]">{item.product.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {item.product.sku}
                            {item.product.photoCount > 0 ? ` · сейчас ${item.product.photoCount} фото` : ""}
                          </p>
                        </td>
                        <td className="px-3 py-2">
                          {previews[item.product.id]?.length ? (
                            <div className="flex gap-1.5">
                              {previews[item.product.id].map((url) => (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img key={url} src={url} alt="" className="size-9 rounded-md border object-cover" />
                              ))}
                              {item.photos.length > 3 ? (
                                <span className="self-center text-xs text-muted-foreground">+{item.photos.length - 3}</span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {item.photos.length} {plural(item.photos.length, "фото", "фото", "фото")}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {scan.unmatched.slice(0, LIST_LIMIT).map((photo) => (
                      <tr key={photo.entry.path} className="border-t">
                        <td className="px-3 py-2">
                          <p className="font-medium text-amber-700 [overflow-wrap:anywhere]">{photo.fileName}</p>
                          <p className="text-xs text-muted-foreground">
                            нет товара с артикулом «{photo.guess}»
                          </p>
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">пропустим</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {scan.products.length > LIST_LIMIT || scan.unmatched.length > LIST_LIMIT ? (
                  <p className="border-t px-3 py-2 text-xs text-muted-foreground">Показаны первые {LIST_LIMIT} товаров и файлов.</p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3 p-4">
              <h2 className="text-base font-semibold">Если у товара уже есть фото</h2>
              <div className="space-y-2">
                {[
                  { value: false, title: "Добавить к имеющимся", text: "новые встанут после старых" },
                  { value: true, title: "Заменить", text: "старые фото товара удалятся" },
                ].map((option) => (
                  <label
                    key={String(option.value)}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm",
                      replace === option.value ? "border-primary bg-blue-50" : "hover:bg-slate-50",
                      (running || finished) && "pointer-events-none opacity-70",
                    )}
                  >
                    <input
                      type="radio"
                      name="photo-mode"
                      className="mt-0.5 accent-blue-600"
                      checked={replace === option.value}
                      onChange={() => setReplace(option.value)}
                    />
                    <span>
                      <span className="block font-semibold">{option.title}</span>
                      <span className="text-muted-foreground">{option.text}</span>
                    </span>
                  </label>
                ))}
              </div>
              {totals.leftOut > 0 ? (
                <p className="text-xs text-muted-foreground">
                  У товара может быть до {MAX_PRODUCT_PHOTOS} фото: {number(totals.leftOut)} лишних не загрузим.
                </p>
              ) : null}

              {upload ? (
                <div>
                  <div className="mb-1.5 mt-1 h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-500 to-blue-400 transition-all"
                      style={{ width: `${upload.total ? Math.round((upload.uploaded / upload.total) * 100) : 100}%` }}
                    />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {upload.phase === "running"
                      ? `Загружено ${number(upload.uploaded)} из ${number(upload.total)} · копии WebP 1600 и 480 px делаются сами`
                      : `${upload.phase === "stopped" ? "Остановлено" : "Готово"}: фото у ${number(upload.products)} ${plural(upload.products, "товара", "товаров", "товаров")}` +
                        (upload.removed > 0 ? `, заменено старых ${number(upload.removed)}` : "")}
                  </p>
                  {upload.errors.length > 0 ? (
                    <ul className="mt-2 max-h-40 space-y-1 overflow-auto rounded-lg bg-red-50 p-2 text-xs text-red-700">
                      {upload.errors.slice(0, 100).map((message, index) => (
                        <li key={index}>{message}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              <div className="flex justify-end gap-2">
                {running ? (
                  <Button variant="outline" size="sm" onClick={() => (stopRef.current = true)}>
                    <Square />
                    Остановить
                  </Button>
                ) : finished ? (
                  <Button variant="outline" size="sm" onClick={() => setScan(null)}>
                    <CheckCircle2 />
                    Готово
                  </Button>
                ) : (
                  <Button disabled={totals.photos === 0} onClick={() => void startUpload()}>
                    <UploadCloud />
                    Загрузить {number(totals.photos)} фото
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
