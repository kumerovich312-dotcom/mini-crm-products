"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ImageIcon, Loader2, Trash2, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { uploadMediaFile } from "@/lib/media-client";
import { removeCompanyLogo, setCompanyLogo } from "@/modules/company/settings.actions";

const ALLOWED_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_BYTES = 2 * 1024 * 1024;

/** Company logo for the side menu: upload (PNG, JPG, WebP up to 2 MB), replace or remove. */
export function CompanyLogoCard({
  companyId,
  companyName,
  initialLogoUrl,
}: {
  companyId: string;
  companyName: string;
  initialLogoUrl: string | null;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [logoUrl, setLogoUrl] = useState(initialLogoUrl);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleFile(file: File | undefined) {
    if (inputRef.current) inputRef.current.value = "";
    if (!file) return;
    setError(null);

    const extension = ALLOWED_TYPES[file.type];
    if (!extension) {
      setError("Загрузите картинку PNG, JPG или WebP.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Логотип должен быть не больше 2 МБ.");
      return;
    }

    setIsBusy(true);
    try {
      const path = `${companyId}/branding/logo-${Date.now()}.${extension}`;
      const upload = await uploadMediaFile(path, file);
      if (upload.error !== null) {
        setError(upload.error);
        return;
      }
      const result = await setCompanyLogo(upload.path);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLogoUrl(result.data.logoUrl);
      router.refresh();
    } catch (exception) {
      logAppError("Company logo upload error", exception);
      setError(getErrorMessage(exception));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleRemove() {
    setError(null);
    setIsBusy(true);
    try {
      const result = await removeCompanyLogo();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLogoUrl(null);
      router.refresh();
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <ImageIcon className="size-5" />
          </div>
          <div>
            <CardTitle>Логотип</CardTitle>
            <CardDescription>Показывается вверху бокового меню. PNG, JPG или WebP, до 2 МБ.</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-white">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt={`Логотип ${companyName}`} className="size-full object-contain p-1" />
          ) : (
            <span className="flex size-full items-center justify-center bg-primary text-2xl font-semibold text-primary-foreground">
              {companyName.trim()[0]?.toUpperCase() ?? "К"}
            </span>
          )}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(event) => void handleFile(event.target.files?.[0])}
            />
            <Button type="button" variant="outline" disabled={isBusy} onClick={() => inputRef.current?.click()}>
              {isBusy ? <Loader2 className="animate-spin" /> : <UploadCloud />}
              {logoUrl ? "Заменить логотип" : "Загрузить логотип"}
            </Button>
            {logoUrl ? (
              <Button type="button" variant="ghost" disabled={isBusy} onClick={() => void handleRemove()}>
                <Trash2 />
                Удалить
              </Button>
            ) : null}
          </div>
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
          {!logoUrl && !error ? (
            <p className="text-xs text-muted-foreground">Пока логотипа нет, в меню видна первая буква названия.</p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
