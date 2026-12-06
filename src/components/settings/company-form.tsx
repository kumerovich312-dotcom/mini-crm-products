"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { Notice } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { uploadMediaFile } from "@/lib/media-client";
import { removeCompanyLogo, setCompanyLogo, updateCompanyProfile } from "@/modules/company/settings.actions";

// «Настройки → Компания»: the name, the logo and the currency. The logo is saved as soon as it is picked;
// the name and the currency — by «Сохранить».

const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const CURRENCIES = [
  { code: "KGS", label: "Сом (KGS)" },
  { code: "KZT", label: "Тенге (KZT)" },
  { code: "USD", label: "Доллар (USD)" },
  { code: "EUR", label: "Евро (EUR)" },
];

type NoticeState = { tone: "ok" | "error"; text: string } | null;

export function CompanyForm({ companyId, name, currency, logoUrl }: { companyId: string; name: string; currency: string; logoUrl: string | null }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState({ name, currency });
  const [draft, setDraft] = useState({ name, currency });
  const [logo, setLogo] = useState(logoUrl);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [saving, startSaving] = useTransition();
  const changed = draft.name.trim() !== saved.name || draft.currency !== saved.currency;

  async function pickLogo(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    const extension = LOGO_TYPES[file.type];
    if (!extension) return setNotice({ tone: "error", text: "Загрузите картинку PNG, JPG или WebP." });
    if (file.size > LOGO_MAX_BYTES) return setNotice({ tone: "error", text: "Логотип должен быть не больше 2 МБ." });
    setNotice(null);
    setLogoBusy(true);
    try {
      const upload = await uploadMediaFile(`${companyId}/branding/logo-${Date.now()}.${extension}`, file);
      if (upload.error !== null) return setNotice({ tone: "error", text: upload.error });
      const result = await setCompanyLogo(upload.path);
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      setLogo(result.data.logoUrl);
      setNotice({ tone: "ok", text: "Логотип сохранён." });
      router.refresh();
    } catch (exception) {
      logAppError("Company logo upload error", exception);
      setNotice({ tone: "error", text: getErrorMessage(exception) });
    } finally {
      setLogoBusy(false);
    }
  }

  async function removeLogo() {
    setNotice(null);
    setLogoBusy(true);
    try {
      const result = await removeCompanyLogo();
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      setLogo(null);
      setNotice({ tone: "ok", text: "Логотип убран." });
      router.refresh();
    } finally {
      setLogoBusy(false);
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.name.trim()) return setNotice({ tone: "error", text: "Название компании не должно быть пустым." });
    setNotice(null);
    startSaving(async () => {
      const result = await updateCompanyProfile({ name: draft.name, currency: draft.currency });
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      const next = { name: result.data.name, currency: result.data.currency };
      setSaved(next);
      setDraft(next);
      setNotice({ tone: "ok", text: "Сохранено." });
      // The side menu shows the company name: re-render the server layout.
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <Notice notice={notice} onClose={() => setNotice(null)} />
      <Card className="overflow-hidden">
        <form onSubmit={submit}>
          <div className="flex flex-col gap-6 p-5 sm:flex-row sm:items-start">
            <div className="flex shrink-0 flex-col items-center gap-2 sm:w-36">
              <div className="flex size-[104px] items-center justify-center overflow-hidden rounded-[22px] border bg-white">
                {logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logo} alt="Логотип" className="size-full object-contain p-1.5" />
                ) : (
                  <span className="flex size-full items-center justify-center bg-primary text-[44px] font-bold text-primary-foreground">
                    {(draft.name.trim()[0] ?? "К").toUpperCase()}
                  </span>
                )}
              </div>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(event) => void pickLogo(event.target.files?.[0])} />
              <button
                type="button"
                disabled={logoBusy}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary hover:underline disabled:opacity-60"
              >
                {logoBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {logo ? "Заменить логотип" : "Загрузить логотип"}
              </button>
              {logo ? (
                <button type="button" disabled={logoBusy} onClick={() => void removeLogo()} className="text-[13px] text-muted-foreground hover:text-red-600 disabled:opacity-60">
                  Убрать
                </button>
              ) : null}
            </div>
            <div className="grid w-full max-w-[420px] gap-4">
              <label className="block space-y-1.5">
                <span className="block text-sm font-semibold">Название</span>
                <Input value={draft.name} maxLength={120} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} aria-label="Название" />
              </label>
              <label className="block space-y-1.5">
                <span className="block text-sm font-semibold">Валюта</span>
                <select
                  className={selectClassName}
                  value={draft.currency}
                  onChange={(event) => setDraft((current) => ({ ...current, currency: event.target.value }))}
                  aria-label="Валюта"
                >
                  {CURRENCIES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="flex justify-end border-t bg-slate-50/60 px-5 py-3.5">
            <Button type="submit" disabled={saving || !changed}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              Сохранить
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
