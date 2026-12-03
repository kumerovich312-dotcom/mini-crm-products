"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Barcode, Bot, Building2, ChevronRight, Loader2, Monitor, Save, ShieldCheck, Store, UploadCloud } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { CompanyLogoCard } from "@/components/settings/company-logo-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { getErrorMessage, logAppError } from "@/lib/errors";
import {
  MAX_SKU_DIGITS,
  MAX_SKU_NUMBER,
  MIN_SKU_DIGITS,
  SKU_PREFIX_PATTERN,
  formatSku,
} from "@/modules/catalog/sku-format";
import { gtinCheckDigit } from "@/modules/catalog/variant-helpers";

import {
  getCompanySettings,
  updateCompanySettings,
  type CompanySettings,
} from "@/modules/company/settings.actions";

type SettingsState = {
  companyName: string;
  companySlug: string;
  companyCode: string;
  technicalCompanyId: string;
  skuPrefix: string;
  skuNumberDigits: string;
  skuNextNumber: string;
  variantSkuMode: CompanySettings["variant_sku_mode"];
  currency: string;
};

const initialSettings: SettingsState = {
  companyName: "",
  companySlug: "",
  companyCode: "",
  technicalCompanyId: "",
  skuPrefix: "",
  skuNumberDigits: "5",
  skuNextNumber: "1",
  variantSkuMode: "values",
  currency: "KGS",
};

const SKU_DIGIT_OPTIONS = Array.from({ length: MAX_SKU_DIGITS - MIN_SKU_DIGITS + 1 }, (_, index) => MIN_SKU_DIGITS + index);

function stateFromCompany(company: CompanySettings): SettingsState {
  return {
    companyName: company.name,
    companySlug: company.slug,
    companyCode: company.company_code ?? "",
    technicalCompanyId: company.id,
    skuPrefix: company.sku_prefix,
    skuNumberDigits: String(company.sku_number_digits),
    skuNextNumber: String(company.sku_next_number),
    variantSkuMode: company.variant_sku_mode,
    currency: company.currency,
  };
}

/** The shop's own EAN-13 for a counter value: 20 + ten digits + check digit. */
function ownBarcode(counter: number) {
  const body = `20${String(counter).padStart(10, "0")}`;
  return `${body}${gtinCheckDigit(body)}`;
}

const selectClass = selectClassName;

function SectionIcon({ icon: Icon }: { icon: typeof Building2 }) {
  return (
    <div className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
      <Icon className="size-5" />
    </div>
  );
}

/** A settings section that lives on its own page. */
function SettingsLink({ href, icon: Icon, title, text }: { href: string; icon: typeof Building2; title: string; text: string }) {
  return (
    <Link
      href={href}
      className="group flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm transition-colors hover:border-primary/40 hover:bg-primary/5"
    >
      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
        <Icon className="size-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label className="text-sm font-medium" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

function ExampleLine({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-right">
        <span className="font-mono text-base font-semibold text-blue-700">{value}</span>
        {note ? <span className="ml-2 text-xs text-muted-foreground">{note}</span> : null}
      </span>
    </div>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const [settings, setSettings] = useState(initialSettings);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof SettingsState, string>>>({});
  const [pageError, setPageError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isTelegramConnected, setIsTelegramConnected] = useState(false);
  const [telegramCode, setTelegramCode] = useState<string | null>(null);
  const [telegramCodeExpiresAt, setTelegramCodeExpiresAt] = useState<string | null>(null);
  const [isGeneratingTelegramCode, setIsGeneratingTelegramCode] = useState(false);
  // Counters as loaded: the SKU counter is sent only when changed here (it moves on as products are created).
  const [loadedSkuNextNumber, setLoadedSkuNextNumber] = useState("1");
  const [barcodeNextNumber, setBarcodeNextNumber] = useState(1);

  function updateSetting<K extends keyof SettingsState>(field: K, value: SettingsState[K]) {
    setSettings((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setSuccessMessage(null);
  }

  const loadSettings = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    setSuccessMessage(null);

    try {
      const result = await getCompanySettings();

      if (!result.ok) {
        setPageError(result.error);
        setSettings(initialSettings);
        return;
      }

      const { company, isTelegramConnected, logoUrl: currentLogoUrl } = result.data;
      setLogoUrl(currentLogoUrl);

      setSettings(stateFromCompany(company));
      setLoadedSkuNextNumber(String(company.sku_next_number));
      setBarcodeNextNumber(company.barcode_next_number);
      setIsTelegramConnected(isTelegramConnected);
    } catch (error) {
      logAppError("Settings load error", error);
      setPageError(getErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  function validateSettings() {
    const nextErrors: Partial<Record<keyof SettingsState, string>> = {};

    if (!settings.companyName.trim()) {
      nextErrors.companyName = "Название компании не должно быть пустым";
    }

    if (!settings.companySlug.trim()) {
      nextErrors.companySlug = "Slug компании не должен быть пустым";
    }

    if (!/^[a-zA-Z0-9-]+$/.test(settings.companySlug.trim())) {
      nextErrors.companySlug = "Slug может содержать латиницу, цифры и дефис";
    }

    if (!SKU_PREFIX_PATTERN.test(settings.skuPrefix.trim().toUpperCase())) {
      nextErrors.skuPrefix = "Латиница и цифры, от 2 до 6 символов";
    }

    const nextNumber = Number(settings.skuNextNumber);
    if (!/^\d+$/.test(settings.skuNextNumber) || nextNumber < 1 || nextNumber > MAX_SKU_NUMBER) {
      nextErrors.skuNextNumber = "Целое число от 1";
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function saveSettings() {
    // technicalCompanyId is only filled after the company has loaded successfully.
    if (!settings.technicalCompanyId || !validateSettings()) {
      return;
    }

    setIsSaving(true);
    setPageError(null);
    setSuccessMessage(null);

    try {
      const result = await updateCompanySettings({
        name: settings.companyName.trim(),
        slug: settings.companySlug.trim().toLowerCase(),
        skuPrefix: settings.skuPrefix.trim().toUpperCase(),
        skuNumberDigits: Number(settings.skuNumberDigits),
        skuNextNumber: settings.skuNextNumber === loadedSkuNextNumber ? null : Number(settings.skuNextNumber),
        variantSkuMode: settings.variantSkuMode,
        currency: settings.currency,
      });

      if (!result.ok) {
        setPageError(result.error);
        return;
      }

      const company = result.data;

      setSettings(stateFromCompany(company));
      setLoadedSkuNextNumber(String(company.sku_next_number));
      setBarcodeNextNumber(company.barcode_next_number);
      setSuccessMessage("Настройки сохранены");
      // The side menu shows the company name: re-render the server layout.
      router.refresh();
    } catch (error) {
      logAppError("Settings company save exception", error);
      setPageError(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  async function generateTelegramCode() {
    setIsGeneratingTelegramCode(true);
    setPageError(null);
    setSuccessMessage(null);
    setTelegramCode(null);
    setTelegramCodeExpiresAt(null);

    try {
      // The route authenticates with the HttpOnly session cookie, which fetch sends for same-origin requests.
      const response = await fetch("/api/telegram/generate-code", { method: "POST" });

      if (response.status === 401) {
        setPageError("Сессия пользователя не найдена. Войдите заново.");
        return;
      }

      const payload = (await response.json()) as { code?: string; expires_at?: string; error?: string };

      if (!response.ok || !payload.code) {
        throw new Error(payload.error ?? "Не удалось сгенерировать код подключения.");
      }

      setTelegramCode(payload.code);
      setTelegramCodeExpiresAt(payload.expires_at ?? null);
      setSuccessMessage("Код подключения создан");
    } catch (error) {
      logAppError("Settings telegram code error", error);
      setPageError(getErrorMessage(error));
    } finally {
      setIsGeneratingTelegramCode(false);
    }
  }

  const examplePrefix = settings.skuPrefix.trim().toUpperCase() || "ABC";
  const exampleNumber = Number(settings.skuNextNumber) >= 1 ? Number(settings.skuNextNumber) : 1;
  const exampleSku = formatSku(examplePrefix, Number(settings.skuNumberDigits), exampleNumber);
  const exampleVariantSku = settings.variantSkuMode === "values" ? `${exampleSku}-38` : `${exampleSku}-1`;

  return (
    <>
      <PageHeader
        title="Настройки"
        description="Компания, логотип, артикулы, штрих-коды и валюта."
        action={
          <Button onClick={() => void saveSettings()} disabled={isLoading || isSaving}>
            {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
            Сохранить настройки
          </Button>
        }
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      {successMessage ? (
        <Card className="mb-6 border-emerald-100 bg-emerald-50">
          <CardContent className="p-5 text-sm text-emerald-700">{successMessage}</CardContent>
        </Card>
      ) : null}

      {isLoading ? (
        <Card>
          <CardContent className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 className="animate-spin" />
            Загрузка настроек
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-3 md:grid-cols-2">
            <SettingsLink
              href="/dashboard/warehouses?from=settings"
              icon={Store}
              title="Склады и точки"
              text="Магазины, склады и пункты выдачи: где лежит товар и где продают."
            />
            <SettingsLink
              href="/dashboard/settings/registers"
              icon={Monitor}
              title="Кассы магазинов"
              text="Кассы точек, привязка компьютеров и что с ними сейчас."
            />
            <SettingsLink
              href="/dashboard/settings/roles"
              icon={ShieldCheck}
              title="Роли и права"
              text="Что может владелец, администратор, продавец, кладовщик и другие."
            />
          </div>
          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <SectionIcon icon={Building2} />
                <div>
                  <CardTitle>Компания</CardTitle>
                  <CardDescription>Название, адрес в системе и валюта.</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <FieldLabel htmlFor="company-code">Номер компании</FieldLabel>
                <Input id="company-code" value={settings.companyCode || "Будет создан после миграции"} disabled />
                <p className="text-xs text-muted-foreground">Красивый публичный номер. UUID компании не заменяет.</p>
              </div>
              <div className="space-y-2">
                <FieldLabel htmlFor="company-id">Технический ID</FieldLabel>
                <Input id="company-id" value={settings.technicalCompanyId} disabled />
              </div>
              <div className="space-y-2">
                <FieldLabel htmlFor="company-name">Название компании</FieldLabel>
                <Input
                  id="company-name"
                  value={settings.companyName}
                  onChange={(event) => updateSetting("companyName", event.target.value)}
                />
                {errors.companyName ? <p className="text-xs text-red-600">{errors.companyName}</p> : null}
              </div>
              <div className="space-y-2">
                <FieldLabel htmlFor="company-slug">Slug компании</FieldLabel>
                <Input
                  id="company-slug"
                  value={settings.companySlug}
                  onChange={(event) => updateSetting("companySlug", event.target.value.toLowerCase())}
                />
                {errors.companySlug ? <p className="text-xs text-red-600">{errors.companySlug}</p> : null}
              </div>
              <div className="space-y-2">
                <FieldLabel htmlFor="currency">Валюта</FieldLabel>
                <select
                  id="currency"
                  className={selectClass}
                  value={settings.currency}
                  onChange={(event) => updateSetting("currency", event.target.value)}
                >
                  <option value="KGS">KGS</option>
                  <option value="KZT">KZT</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                </select>
              </div>
            </CardContent>
          </Card>

          <CompanyLogoCard
            companyId={settings.technicalCompanyId}
            companyName={settings.companyName}
            initialLogoUrl={logoUrl}
          />

          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <SectionIcon icon={Barcode} />
                <div>
                  <CardTitle>Артикулы и штрих-коды</CardTitle>
                  <CardDescription>
                    Как система называет новые товары и какие коды печатает на наклейках.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2 rounded-lg border bg-blue-50 p-4">
                <ExampleLine label="Следующий товар" value={exampleSku} />
                <ExampleLine
                  label="Его вариант (например, размер 38)"
                  value={exampleVariantSku}
                />
                <ExampleLine label="Штрих-код следующего товара" value={ownBarcode(barcodeNextNumber)} note="EAN-13" />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <FieldLabel htmlFor="sku-prefix">Префикс артикула</FieldLabel>
                  <Input
                    id="sku-prefix"
                    value={settings.skuPrefix}
                    maxLength={6}
                    onChange={(event) => updateSetting("skuPrefix", event.target.value.toUpperCase())}
                  />
                  {errors.skuPrefix ? (
                    <p className="text-xs text-red-600">{errors.skuPrefix}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">Латиница и цифры, от 2 до 6 символов.</p>
                  )}
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="sku-digits">Цифр в номере</FieldLabel>
                  <select
                    id="sku-digits"
                    className={selectClass}
                    value={settings.skuNumberDigits}
                    onChange={(event) => updateSetting("skuNumberDigits", event.target.value)}
                  >
                    {SKU_DIGIT_OPTIONS.map((digits) => (
                      <option key={digits} value={String(digits)}>
                        {digits} — {formatSku(examplePrefix, digits, 1)}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">Недостающие цифры дополняются нулями слева.</p>
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="sku-next-number">Следующий номер</FieldLabel>
                  <Input
                    id="sku-next-number"
                    inputMode="numeric"
                    value={settings.skuNextNumber}
                    onChange={(event) => updateSetting("skuNextNumber", event.target.value.replace(/\D/g, ""))}
                  />
                  {errors.skuNextNumber ? (
                    <p className="text-xs text-red-600">{errors.skuNextNumber}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Растёт сам с каждым новым товаром. Занятые номера пропускаются.
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="variant-sku-mode">Артикулы вариантов</FieldLabel>
                  <select
                    id="variant-sku-mode"
                    className={selectClass}
                    value={settings.variantSkuMode}
                    onChange={(event) =>
                      updateSetting("variantSkuMode", event.target.value as SettingsState["variantSkuMode"])
                    }
                  >
                    <option value="values">По значениям: {exampleSku}-38</option>
                    <option value="number">По порядку: {exampleSku}-1, -2…</option>
                  </select>
                  <p className="text-xs text-muted-foreground">По значениям — размер, цвет латиницей: …-38-CHERNYY.</p>
                </div>
              </div>

              <div className="space-y-2 rounded-lg border bg-slate-50 p-4 text-sm text-muted-foreground">
                <p>
                  <span className="font-medium text-foreground">Артикул</span> можно вписать вручную в карточке
                  товара. Изменение настроек не трогает уже выданные артикулы — они напечатаны на наклейках и известны
                  ботам.
                </p>
                <p>
                  <span className="font-medium text-foreground">Штрих-код</span> есть у каждого товара и у каждого
                  варианта. Система выдаёт свой EAN-13, который начинается с 20: такие коды предназначены для
                  использования внутри магазина. Если на товаре уже есть заводской штрих-код, впишите его в карточке
                  товара — тогда клеить свою наклейку не нужно.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <SectionIcon icon={UploadCloud} />
                <div>
                  <CardTitle>Медиа и API</CardTitle>
                  <CardDescription>Эти настройки будут подключены отдельным этапом.</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="rounded-lg border bg-slate-50 p-4 text-sm text-muted-foreground">
                Переключатели обработки медиа, Telegram и лимитов API скрыты как рабочие настройки, чтобы не создавать
                ощущение сохранения без влияния на продукт. Сейчас реально сохраняются настройки компании, валюты, артикулов и штрих-кодов.
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-3">
                <SectionIcon icon={Bot} />
                <div>
                  <CardTitle>Telegram-бот</CardTitle>
                  <CardDescription>Подключение Telegram-чата к текущей компании.</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg border bg-slate-50 p-4 text-sm">
                <span className="font-medium">Статус: </span>
                <span className={isTelegramConnected ? "text-emerald-700" : "text-muted-foreground"}>
                  {isTelegramConnected ? "подключён" : "не подключён"}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={isGeneratingTelegramCode}
                onClick={() => void generateTelegramCode()}
              >
                {isGeneratingTelegramCode ? <Loader2 className="animate-spin" /> : <Bot />}
                Сгенерировать код подключения
              </Button>
              {telegramCode ? (
                <div className="rounded-lg border border-blue-100 bg-blue-50 p-4">
                  <p className="text-sm text-muted-foreground">Отправьте этот код боту:</p>
                  <p className="mt-1 font-mono text-2xl font-semibold text-blue-700">{telegramCode}</p>
                  {telegramCodeExpiresAt ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Код действует до {new Intl.DateTimeFormat("ru-RU", {
                        hour: "2-digit",
                        minute: "2-digit",
                      }).format(new Date(telegramCodeExpiresAt))}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">Токен и секрет webhook в интерфейсе не отображаются.</p>
            </CardContent>
          </Card>

          <div className="flex justify-end">
            <Button onClick={() => void saveSettings()} disabled={isSaving}>
              {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
              Сохранить настройки
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
