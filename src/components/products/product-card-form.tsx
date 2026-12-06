"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ConciergeBell,
  Copy,
  ImageIcon,
  Loader2,
  Package,
  Play,
  Plus,
  Printer,
  Save,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";

import { CategoryPicker } from "@/components/catalog/category-picker";
import { AiDescriptionDialog, type AiCardContext, type AiInsert } from "@/components/products/ai-description-dialog";
import { productListNeighbours } from "@/components/products/list-navigation";
import {
  CheckFlag,
  ClientPreview,
  CompletenessCard,
  FieldLabel,
  HistoryList,
  RichTextEditor,
  SeoSnippet,
  StatusSegment,
  discountLabel,
  plural,
  type CardTab,
  type ClientPreviewData,
  type CompletenessItem,
} from "@/components/products/product-card-parts";
import {
  ProductMediaTab,
  mainPhotoId,
  type CardMediaItem,
  type CardMediaType,
  type MediaVariantChoice,
} from "@/components/products/product-media-tab";
import {
  ProductVariantsCard,
  emptyVariantsState,
  variantRowStock,
  variantRows,
  variantsPayload,
  variantsProblem,
  variantsStateFromProduct,
  variantsTotalStock,
  type VariantsState,
} from "@/components/products/product-variants-card";
import { ProductStockTab } from "@/components/stock/product-stock-tab";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createId } from "@/lib/create-id";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { uploadMediaFile as storeMediaFile } from "@/lib/media-client";
import { currencyLabel, formatAmount, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { AI_ASK_MARK, countAskMarks, type AiDescriptionPart } from "@/modules/catalog/ai-description";
import {
  SLUG_PATTERN,
  fieldAppliesToCategory,
  flattenCategoryTree,
  slugify,
} from "@/modules/catalog/category-tree";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SHORT_DESCRIPTION_LENGTH,
  renderRichText,
  richTextToPlain,
} from "@/modules/catalog/rich-text";
import {
  barcodeProblem,
  cleanBarcode,
  formatQuantity,
  parseMoney,
  parseQuantity,
  variantLabel,
} from "@/modules/catalog/variant-helpers";
import { markAiTextsChecked } from "@/modules/catalog/ai-bulk.actions";
import { getCurrentAccount } from "@/modules/company/account.actions";
import type { CustomField, ProductCustomValue, ProductKind, ProductMedia, ProductStatus } from "@/types/database";

import {
  duplicateProduct,
  getProductHistory,
  reorderProductMedia,
  setProductMediaOption,
  type ProductHistoryEntry,
} from "@/modules/catalog/product-card.actions";
import {
  addProductMedia,
  getProductForEdit,
  getProductFormData,
  removeProductMedia,
  saveProduct,
  type ProductFormData,
} from "@/modules/catalog/product-form.actions";

// The product card, variant "passport + tabs": a sticky bar with the status and Save (Ctrl+S),
// the passport on the left (photo, price, stock, completeness, where it is shown) and one topic
// per tab on the right.

const MAX_PHOTO_SIZE = 20 * 1024 * 1024;
const MAX_VIDEO_SIZE = 300 * 1024 * 1024;
const MAX_PHOTOS = 10;
const MAX_VIDEOS = 3;
// No HEIC: the iPhone then sends a JPEG copy, which every browser and messenger shows.
const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const VIDEO_MIME_TYPES = ["video/mp4", "video/quicktime"];
const PHOTO_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];
const VIDEO_EXTENSIONS = [".mp4", ".mov"];
const MAX_SEO_TITLE_LENGTH = 120;
const MAX_SEO_DESCRIPTION_LENGTH = 300;
const MAX_SLUG_LENGTH = 100;
const MIN_KEYWORDS = 3;
const PASSPORT_VARIANT_ROWS = 6;
const FLASH_KEY = "product-card-flash";
const LEAVE_MESSAGE = "Есть несохранённые изменения. Уйти без сохранения?";

type ProductFormMode = "new" | "edit";

type ProductFormState = {
  name: string;
  sku: string;
  /** Barcode of a product without variants; empty: the shop's own EAN-13 is given on save. */
  barcode: string;
  categoryId: string;
  price: string;
  /** Crossed-out price; empty for none. */
  compareAtPrice: string;
  stock: string;
  status: ProductStatus;
  shortDescription: string;
  description: string;
  slug: string;
  seoTitle: string;
  seoDescription: string;
  /** «Товар / Услуга»: a service has no stock, variants or barcode. */
  kind: ProductKind;
  /** Services: the cashier types the price at each sale. */
  priceAtSale: boolean;
  /** Services: the sale counts in the seller's percent. */
  inSalesPercent: boolean;
};

type CustomFieldValue = string | boolean;
type CustomFieldValuesState = Record<string, CustomFieldValue>;

type VisibilityState = {
  /** The owner's choice; the bot sees the product only while it is active or out of stock. */
  forBot: boolean;
  onSite: boolean;
};

type HistoryState = { entries: ProductHistoryEntry[]; loading: boolean; error: string | null; loaded: boolean };

type Flash = { notice?: string; error?: string };

/** What the card had before an AI draft was inserted, for "Отменить вставку". */
type AiUndo = {
  texts: Pick<ProductFormState, "shortDescription" | "description" | "seoTitle" | "seoDescription">;
  keywords: string[];
  summary: string;
};

const AI_NOT_CONNECTED =
  "ИИ не подключён: на сервере не задан ключ OpenAI. Добавьте OPENAI_API_KEY в .env.local и перезапустите приложение.";

/** Where the first "[уточните]" is: the tab and the field to select it in. */
const ASK_MARK_FIELDS: Array<{ key: keyof AiUndo["texts"]; tab: CardTab; elementId: string }> = [
  { key: "description", tab: "description", elementId: "description" },
  { key: "shortDescription", tab: "main", elementId: "short-description" },
  { key: "seoTitle", tab: "seo", elementId: "seo-title" },
  { key: "seoDescription", tab: "seo", elementId: "seo-description" },
];

const KINDS: Array<{ id: ProductKind; label: string; icon: typeof Package }> = [
  { id: "goods", label: "Товар", icon: Package },
  { id: "service", label: "Услуга", icon: ConciergeBell },
];

function emptyForm(status: ProductStatus, kind: ProductKind = "goods"): ProductFormState {
  return {
    name: "",
    sku: "",
    barcode: "",
    categoryId: "",
    price: "",
    compareAtPrice: "",
    stock: "0",
    status,
    shortDescription: "",
    description: "",
    slug: "",
    seoTitle: "",
    seoDescription: "",
    kind,
    priceAtSale: false,
    inSalesPercent: true,
  };
}

function botAllowed(status: ProductStatus) {
  return status === "active" || status === "out_of_stock";
}

function writeFlash(flash: Flash) {
  try {
    sessionStorage.setItem(FLASH_KEY, JSON.stringify(flash));
  } catch {
    // Storage unavailable: the message is simply not shown on the next page.
  }
}

function readFlash(): Flash | null {
  try {
    const raw = sessionStorage.getItem(FLASH_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(FLASH_KEY);
    return JSON.parse(raw) as Flash;
  } catch {
    return null;
  }
}

function formatFileSize(size: number) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} КБ`;
  return `${(size / 1024 / 1024).toFixed(1)} МБ`;
}

function getFileExtension(fileName: string) {
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex === -1 ? "" : fileName.slice(dotIndex).toLowerCase();
}

function createMediaStorageFileName(file: File, sku: string) {
  const extension = getFileExtension(file.name) || (file.type === "image/png" ? ".png" : ".jpg");
  const base =
    sku
      .trim()
      .replace(/\s+/g, "-")
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .toUpperCase() || "MEDIA";
  const shortId = createId().replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 6);
  return `${base}-${shortId}${extension}`;
}

function getFileLimitError(file: File, type: CardMediaType) {
  const extension = getFileExtension(file.name);
  const supported =
    type === "photo"
      ? PHOTO_MIME_TYPES.includes(file.type) || PHOTO_EXTENSIONS.includes(extension)
      : VIDEO_MIME_TYPES.includes(file.type) || VIDEO_EXTENSIONS.includes(extension);
  if (!supported) {
    return type === "photo"
      ? `«${file.name}»: формат фото не поддерживается. Подойдут JPG, PNG и WebP.`
      : `«${file.name}»: формат видео не поддерживается. Подойдут MP4 и MOV.`;
  }
  if (type === "photo" && file.size > MAX_PHOTO_SIZE) return `«${file.name}»: фото больше 20 МБ.`;
  if (type === "video" && file.size > MAX_VIDEO_SIZE) return `«${file.name}»: видео больше 300 МБ.`;
  return null;
}

function getFieldOptions(field: CustomField) {
  if (!Array.isArray(field.options)) return [];
  return field.options.filter((option): option is string => typeof option === "string");
}

function isEmptyCustomFieldValue(field: CustomField, value: CustomFieldValue | undefined) {
  if (field.field_type === "boolean") return value === undefined;
  return String(value ?? "").trim() === "";
}

function getProductCustomValue(field: CustomField, row: ProductCustomValue): CustomFieldValue {
  if (field.field_type === "number") return row.value_number === null ? "" : String(row.value_number);
  if (field.field_type === "boolean") return Boolean(row.value_boolean);
  return row.value_text ?? "";
}

function mapProductMedia(row: ProductMedia): CardMediaItem {
  const fullUrl = row.processed_url ?? row.original_url;
  return {
    id: row.id,
    name: row.file_name ?? "файл",
    type: row.media_type,
    size: row.file_size_bytes ? formatFileSize(row.file_size_bytes) : "",
    status: row.status,
    source: "existing",
    previewUrl: row.thumbnail_url ?? fullUrl,
    fullUrl,
    optionFieldId: row.option_field_id,
    optionValue: row.option_value,
  };
}

/** The tab where the field from a server error lives. */
function tabForError(message: string): CardTab | undefined {
  const text = message.toLowerCase();
  if (text.includes("адрес страницы") || text.includes("seo")) return "seo";
  if (text.includes("полное описание")) return "description";
  if (text.includes("вариант")) return "variants";
  if (
    ["характеристик", "краткое описание", "цена", "артикул", "штрих-код", "название", "категори", "остаток"].some(
      (word) => text.includes(word),
    )
  ) {
    return "main";
  }
  return undefined;
}

function LengthCounter({ length, max }: { length: number; max: number }) {
  return (
    <span className={cn("text-xs font-normal text-muted-foreground", length > max && "font-medium text-red-600")}>
      {length} / {max}
    </span>
  );
}

export function ProductCardForm({
  mode,
  productId,
  initialCategoryId,
  initialKind,
}: {
  mode: ProductFormMode;
  productId?: string;
  /** New products only: category to pre-select (an unknown id falls back to the first category). */
  initialCategoryId?: string;
  /** New cards only: «Услуга» in the list opens the card as a service. */
  initialKind?: ProductKind;
}) {
  const router = useRouter();
  const isEdit = mode === "edit";
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const saveRef = useRef<() => void>(() => undefined);

  const [meta, setMeta] = useState<ProductFormData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<CardTab>("main");
  // A jump from the passport («Фото», «Цена») or from an error opens another tab. On a phone the passport is
  // far below the form, and the strip of tabs scrolls sideways: bring the chosen tab into sight.
  const tabShown = useRef(false);
  useEffect(() => {
    if (!tabShown.current) {
      tabShown.current = true;
      return;
    }
    document.getElementById(`card-tab-${tab}`)?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [tab]);
  const [form, setForm] = useState<ProductFormState>(() => emptyForm(isEdit ? "active" : "draft", isEdit ? "goods" : initialKind));
  const isService = form.kind === "service";
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState("");
  const [customFieldValues, setCustomFieldValues] = useState<CustomFieldValuesState>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const [media, setMedia] = useState<CardMediaItem[]>([]);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [heroId, setHeroId] = useState<string | null>(null);
  const [variants, setVariants] = useState<VariantsState>(emptyVariantsState);
  // Stock of the saved variants now, by variant id: it changes only by warehouse documents, so it is
  // not part of what the card saves (and not of the unsaved-changes check).
  const [liveStock, setLiveStock] = useState<Record<string, number>>({});
  const [visibility, setVisibility] = useState<VisibilityState>({ forBot: true, onSite: true });
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const [markClean, setMarkClean] = useState(false);
  const [neighbours, setNeighbours] = useState<{ previousId: string | null; nextId: string | null }>({
    previousId: null,
    nextId: null,
  });
  const [duplicating, setDuplicating] = useState(false);
  const [history, setHistory] = useState<HistoryState>({ entries: [], loading: false, error: null, loaded: false });
  const [aiOpen, setAiOpen] = useState(false);
  const [aiParts, setAiParts] = useState<AiDescriptionPart[] | undefined>(undefined);
  const [aiUndo, setAiUndo] = useState<AiUndo | null>(null);
  /** «✦ ИИ · проверить»: «Описания с ИИ» wrote the texts and nobody has checked them yet. */
  const [aiUnchecked, setAiUnchecked] = useState(false);
  const [isCheckingAi, setIsCheckingAi] = useState(false);

  const categories = useMemo(() => meta?.categories ?? [], [meta]);
  const customFieldDefinitions = useMemo(() => meta?.customFields ?? [], [meta]);
  const currency = meta?.currency ?? "KGS";
  const canViewHistory = isEdit && Boolean(meta?.canViewHistory);
  // Characteristics the variants differ by have no value of their own on the product.
  const axisIds = useMemo(() => new Set(variants.enabled ? variants.axes : []), [variants]);
  // Only the characteristics of the chosen category; values of others stay saved but hidden.
  const categoryFields = useMemo(
    () => customFieldDefinitions.filter((field) => fieldAppliesToCategory(field, form.categoryId || null, categories)),
    [categories, customFieldDefinitions, form.categoryId],
  );
  // Variants may keep an axis the new category doesn't have: the server then says what to fix.
  const variantFields = useMemo(
    () => customFieldDefinitions.filter((field) => categoryFields.includes(field) || axisIds.has(field.id)),
    [axisIds, categoryFields, customFieldDefinitions],
  );
  const ownFields = useMemo(() => categoryFields.filter((field) => !axisIds.has(field.id)), [axisIds, categoryFields]);
  const rows = useMemo(() => variantRows(variants), [variants]);
  const categoryPath = useMemo(
    () => flattenCategoryTree(categories).find((row) => row.id === form.categoryId)?.path ?? [],
    [categories, form.categoryId],
  );

  // ---------------------------------------------------------------------------
  // Loading, dirty state, leaving the page
  // ---------------------------------------------------------------------------

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);

  /** quiet: after a save, without the loading state. */
  const loadData = useCallback(
    async (quiet = false) => {
      if (!quiet) setIsLoading(true);

      const formDataResult = await getProductFormData();
      if (!formDataResult.ok) {
        setPageError(formDataResult.error);
        setIsLoading(false);
        return;
      }
      const data = formDataResult.data;
      const defaults = data.customFields.reduce<CustomFieldValuesState>((acc, field) => {
        if (field.field_type === "boolean") acc[field.id] = false;
        return acc;
      }, {});
      setMeta(data);

      if (!isEdit || !productId) {
        const category = data.categories.find((item) => item.id === initialCategoryId) ?? data.categories[0];
        setForm((current) => ({ ...current, categoryId: category?.id ?? "" }));
        setCustomFieldValues(defaults);
        setMarkClean(true);
        setIsLoading(false);
        return;
      }

      const productResult = await getProductForEdit(productId);
      if (!productResult.ok) {
        setPageError(productResult.error);
        setIsLoading(false);
        return;
      }
      const { product, customValues, media: mediaRows, variants: savedVariants } = productResult.data;
      if (!product) {
        setNotFound(true);
        setIsLoading(false);
        return;
      }

      // A product without variants has one variant without options: its barcode is the product's.
      const simpleVariant = savedVariants.find((variant) => Object.keys(variant.options).length === 0);
      setNotFound(false);
      setForm({
        name: product.name,
        sku: product.sku,
        barcode: simpleVariant?.barcode ?? "",
        categoryId: product.category_id ?? "",
        price: String(product.price),
        compareAtPrice: product.compare_at_price === null ? "" : String(product.compare_at_price),
        stock: String(product.stock),
        status: product.status,
        shortDescription: product.short_description ?? "",
        description: product.description ?? "",
        slug: product.slug,
        seoTitle: product.seo_title ?? "",
        seoDescription: product.seo_description ?? "",
        kind: product.kind,
        priceAtSale: product.price_at_sale,
        inSalesPercent: product.in_sales_percent,
      });
      setKeywords(product.keywords);
      setAiUnchecked(Boolean(product.ai_unchecked_at));
      // A draft or hidden product is saved without the bot; once it is active again the bot sees it.
      setVisibility({
        forBot: botAllowed(product.status) ? product.is_visible_in_api : true,
        onSite: product.show_on_site,
      });
      setCustomFieldValues(
        customValues.reduce<CustomFieldValuesState>(
          (acc, row) => {
            const field = data.customFields.find((item) => item.id === row.custom_field_id);
            if (field) acc[field.id] = getProductCustomValue(field, row);
            return acc;
          },
          { ...defaults },
        ),
      );
      setMedia(mediaRows.map(mapProductMedia));
      setVariants(variantsStateFromProduct(savedVariants, data.customFields));
      setLiveStock(Object.fromEntries(savedVariants.map((variant) => [variant.id, Number(variant.stock)])));
      setMarkClean(true);
      setIsLoading(false);
    },
    [isEdit, productId, initialCategoryId],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // A link may open a tab: /dashboard/products/<id>/edit?tab=stock from «Остатки» and documents.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    if (wanted === "stock" || wanted === "variants" || wanted === "media" || wanted === "history") setTab(wanted);
  }, []);

  // Arrows to the neighbours in the product list, and the message left by the previous page.
  useEffect(() => {
    if (isEdit && productId) setNeighbours(productListNeighbours(productId));
    const flash = readFlash();
    if (flash?.error) setPageError(flash.error);
    if (flash?.notice) showNotice(flash.notice);
  }, [isEdit, productId, showNotice]);

  useEffect(() => {
    const previewUrls = previewUrlsRef.current;
    const timer = noticeTimerRef;
    return () => {
      previewUrls.forEach((url) => URL.revokeObjectURL(url));
      previewUrls.clear();
      window.clearTimeout(timer.current);
    };
  }, []);

  const snapshot = useMemo(
    () => JSON.stringify({ form, keywords, customFieldValues, variants, visibility }),
    [customFieldValues, form, keywords, variants, visibility],
  );

  // After a load or a save: what is on screen now is what the database has.
  useEffect(() => {
    if (!markClean) return;
    setSavedSnapshot(snapshot);
    setMarkClean(false);
  }, [markClean, snapshot]);

  const hasPendingMedia = !isEdit && media.some((item) => item.source === "pending");
  const isDirty =
    !isLoading && !markClean && savedSnapshot !== null && (snapshot !== savedSnapshot || hasPendingMedia);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    // Links inside the panel (menu, crumbs) change the page without unloading it.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(LEAVE_MESSAGE)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("click", onClick, true);
    };
  }, [isDirty]);

  // Ctrl+S (Cmd+S) saves, on any keyboard layout.
  useEffect(() => {
    saveRef.current = () => void handleSave();
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === "KeyS") {
        event.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // The history tab loads when opened and again after each change.
  useEffect(() => {
    if (tab !== "history" || !canViewHistory || !productId || history.loaded || history.loading) return;
    setHistory((current) => ({ ...current, loading: true, error: null }));
    void getProductHistory(productId).then((result) =>
      setHistory(
        result.ok
          ? { entries: result.data, loading: false, error: null, loaded: true }
          : { entries: [], loading: false, error: result.error, loaded: true },
      ),
    );
  }, [tab, canViewHistory, productId, history.loaded, history.loading]);

  function invalidateHistory() {
    setHistory((current) => ({ ...current, loaded: false }));
  }

  function goToProduct(id: string | null) {
    if (!id) return;
    if (isDirty && !window.confirm(LEAVE_MESSAGE)) return;
    router.push(`/dashboard/products/${id}/edit`);
  }

  // ---------------------------------------------------------------------------
  // Fields
  // ---------------------------------------------------------------------------

  function updateForm<K extends keyof ProductFormState>(field: K, value: ProductFormState[K]) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  /** «Товар / Услуга». A card with variants stays goods until the variants are taken away. */
  function chooseKind(kind: ProductKind) {
    if (kind === form.kind) return;
    if (kind === "service" && variants.enabled) {
      setPageError("У товара есть варианты, а у услуги их нет. Сначала уберите варианты на вкладке «Варианты».");
      setTab("variants");
      return;
    }
    setPageError(null);
    if (kind === "service" && (tab === "variants" || tab === "stock")) setTab("main");
    setForm((current) => ({ ...current, kind }));
  }

  function updateCustomField(fieldId: string, value: CustomFieldValue) {
    setCustomFieldValues((current) => ({ ...current, [fieldId]: value }));
    setCustomFieldErrors((current) => ({ ...current, [fieldId]: "" }));
  }

  function addKeywords(raw: string) {
    const words = raw
      .split(/[,;\n]/)
      .map((word) => word.trim())
      .filter(Boolean);
    if (words.length === 0) return;
    setKeywords((current) => {
      const next = [...current];
      for (const word of words) {
        if (!next.some((item) => item.toLowerCase() === word.toLowerCase())) next.push(word);
      }
      return next;
    });
    setKeywordInput("");
  }

  // ---------------------------------------------------------------------------
  // Description drafts from AI
  // ---------------------------------------------------------------------------

  function openAi(parts?: AiDescriptionPart[]) {
    if (meta?.ai !== "ready") {
      setPageError(AI_NOT_CONNECTED);
      return;
    }
    setAiParts(parts);
    setAiOpen(true);
  }

  /** The chosen parts of the draft go into the card; Save writes them, "Отменить вставку" takes them back. */
  function applyAi(insert: AiInsert) {
    const done: string[] = [];
    if (insert.shortDescription !== undefined) done.push("краткое описание");
    if (insert.description !== undefined) done.push("полное описание");
    const newWords = (insert.keywords ?? []).filter(
      (word) => !keywords.some((item) => item.toLowerCase() === word.toLowerCase()),
    );
    if (newWords.length > 0) {
      done.push(`${newWords.length} ${plural(newWords.length, ["ключевое слово", "ключевых слова", "ключевых слов"])}`);
    }
    if (insert.seoTitle !== undefined || insert.seoDescription !== undefined) done.push("SEO-тексты");
    if (done.length === 0) return;

    // Two drafts in a row: "Отменить" goes back to the card before the first one.
    setAiUndo((current) => ({
      texts: current?.texts ?? {
        shortDescription: form.shortDescription,
        description: form.description,
        seoTitle: form.seoTitle,
        seoDescription: form.seoDescription,
      },
      keywords: current?.keywords ?? keywords,
      summary: done.join(", "),
    }));
    setForm((current) => ({
      ...current,
      ...(insert.shortDescription !== undefined ? { shortDescription: insert.shortDescription } : {}),
      ...(insert.description !== undefined ? { description: insert.description } : {}),
      ...(insert.seoTitle !== undefined ? { seoTitle: insert.seoTitle } : {}),
      ...(insert.seoDescription !== undefined ? { seoDescription: insert.seoDescription } : {}),
    }));
    if (newWords.length > 0) setKeywords((current) => [...current, ...newWords]);
    setTab(insert.description !== undefined ? "description" : insert.shortDescription !== undefined || newWords.length > 0 ? "main" : "seo");
  }

  async function markAiChecked() {
    if (!productId) return;
    setIsCheckingAi(true);
    const result = await markAiTextsChecked(productId);
    setIsCheckingAi(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setAiUnchecked(false);
    invalidateHistory();
    showNotice("Метка «ИИ · проверить» снята.");
  }

  function undoAi() {
    if (!aiUndo) return;
    setForm((current) => ({ ...current, ...aiUndo.texts }));
    setKeywords(aiUndo.keywords);
    setAiUndo(null);
  }

  /** Opens the tab with the first "[уточните]" and selects it. */
  function showAskMark() {
    const place = ASK_MARK_FIELDS.find((item) => form[item.key].includes(AI_ASK_MARK));
    if (!place) return;
    setTab(place.tab);
    window.setTimeout(() => {
      const element = document.getElementById(place.elementId);
      if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) return;
      const start = element.value.indexOf(AI_ASK_MARK);
      if (start === -1) return;
      element.focus();
      element.setSelectionRange(start, start + AI_ASK_MARK.length);
    }, 50);
  }

  function validateCustomFields() {
    const nextErrors: Record<string, string> = {};
    ownFields.forEach((field) => {
      const value = customFieldValues[field.id];
      const isEmpty = isEmptyCustomFieldValue(field, value);
      if (field.is_required && isEmpty) {
        nextErrors[field.id] = "Обязательное поле";
        return;
      }
      if (isEmpty) return;
      if (field.field_type === "number" && Number.isNaN(Number(value))) nextErrors[field.id] = "Введите число";
      if (field.field_type === "select" && !getFieldOptions(field).includes(String(value))) {
        nextErrors[field.id] = "Выберите значение из списка";
      }
    });
    setCustomFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  // ---------------------------------------------------------------------------
  // Photos and videos
  // ---------------------------------------------------------------------------

  function forgetPreview(url: string | undefined) {
    if (!url?.startsWith("blob:")) return;
    URL.revokeObjectURL(url);
    previewUrlsRef.current.delete(url);
  }

  async function uploadOne(file: File, type: CardMediaType, productIdForMedia: string, sku: string) {
    const limitError = getFileLimitError(file, type);
    if (limitError) return { error: limitError };
    if (!meta) return { error: "Компания текущего пользователя не найдена." };

    const accountResult = await getCurrentAccount();
    if (!accountResult.ok) return { error: `Не удалось проверить сессию: ${accountResult.error}` };
    if (!accountResult.data.user) return { error: "Сессия закончилась. Войдите заново и повторите загрузку." };

    const filePath = `${meta.companyId}/${productIdForMedia}/${createMediaStorageFileName(file, sku)}`;
    try {
      const upload = await storeMediaFile(filePath, file, { contentType: file.type || undefined, upsert: false });
      if (upload.error !== null) {
        logAppError("Product media upload error", { message: upload.error, fileName: file.name, path: filePath });
        return { error: `«${file.name}»: не удалось загрузить файл. ${upload.error}` };
      }
      const insertResult = await addProductMedia({ productId: productIdForMedia, path: upload.path, mediaType: type });
      if (!insertResult.ok) return { error: `«${file.name}»: ${insertResult.error}` };
      return { media: mapProductMedia(insertResult.data) };
    } catch (error) {
      logAppError("Product media upload error", error);
      return { error: `«${file.name}»: не удалось загрузить файл. ${getErrorMessage(error)}` };
    }
  }

  /** Uploads one after another, in the order shown; returns the first error. */
  async function uploadItems(items: CardMediaItem[], productIdForMedia: string, sku: string) {
    let firstError: string | null = null;
    for (const item of items) {
      if (!item.file) continue;
      setMedia((current) =>
        current.map((entry) => (entry.id === item.id ? { ...entry, status: "processing", error: undefined } : entry)),
      );
      const result = await uploadOne(item.file, item.type, productIdForMedia, sku);
      const saved = result.media;
      if (!saved) {
        firstError ??= result.error ?? "Не удалось загрузить файл.";
        setMedia((current) =>
          current.map((entry) => (entry.id === item.id ? { ...entry, status: "failed", error: result.error } : entry)),
        );
        continue;
      }
      forgetPreview(item.previewUrl);
      setMedia((current) => current.map((entry) => (entry.id === item.id ? saved : entry)));
    }
    return firstError;
  }

  function addFiles(files: File[], type: CardMediaType) {
    if (files.length === 0) return;
    setPageError(null);
    const limit = type === "photo" ? MAX_PHOTOS : MAX_VIDEOS;
    const count = media.filter((item) => item.type === type && item.status !== "failed").length;
    if (count + files.length > limit) {
      setPageError(type === "photo" ? `Можно не больше ${MAX_PHOTOS} фото на товар.` : `Можно не больше ${MAX_VIDEOS} видео на товар.`);
      return;
    }
    for (const file of files) {
      const error = getFileLimitError(file, type);
      if (error) {
        setPageError(error);
        return;
      }
    }

    const items: CardMediaItem[] = files.map((file) => {
      const previewUrl = type === "photo" ? URL.createObjectURL(file) : undefined;
      if (previewUrl) previewUrlsRef.current.add(previewUrl);
      return {
        id: createId("media"),
        name: file.name,
        type,
        size: formatFileSize(file.size),
        status: "uploaded",
        source: "pending",
        file,
        previewUrl,
        fullUrl: previewUrl,
        optionFieldId: null,
        optionValue: null,
      };
    });
    setMedia((current) => [...current, ...items]);

    // A saved product gets the files right away; a new one after the first save.
    if (isEdit && productId) {
      setMediaBusy(true);
      void uploadItems(items, productId, form.sku)
        .then((error) => {
          if (error) setPageError(error);
          invalidateHistory();
        })
        .finally(() => setMediaBusy(false));
    }
  }

  async function removeMedia(item: CardMediaItem) {
    if (item.source === "existing") {
      const what = item.type === "photo" ? "фото" : "видео";
      if (!window.confirm(`Удалить ${what} «${item.name}»? Вернуть его будет нельзя.`)) return;
      setMediaBusy(true);
      const result = await removeProductMedia(item.id);
      setMediaBusy(false);
      if (!result.ok) {
        setPageError(result.error);
        return;
      }
      invalidateHistory();
    }
    forgetPreview(item.previewUrl);
    setMedia((current) => current.filter((entry) => entry.id !== item.id));
  }

  async function reorderMedia(next: CardMediaItem[]) {
    const before = media;
    setMedia(next);
    // A new product keeps the order on screen and uploads in it.
    if (!isEdit || !productId) return;
    const ids = next.filter((item) => item.source === "existing").map((item) => item.id);
    const beforeIds = before.filter((item) => item.source === "existing").map((item) => item.id);
    if (ids.join(",") === beforeIds.join(",")) return;
    setMediaBusy(true);
    const result = await reorderProductMedia(productId, ids);
    setMediaBusy(false);
    if (!result.ok) {
      setMedia(before);
      setPageError(result.error);
      return;
    }
    invalidateHistory();
  }

  async function setMediaVariant(item: CardMediaItem, choice: MediaVariantChoice | null) {
    setMediaBusy(true);
    const result = await setProductMediaOption(item.id, choice?.fieldId ?? null, choice?.value ?? null);
    setMediaBusy(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setMedia((current) =>
      current.map((entry) =>
        entry.id === item.id
          ? { ...entry, optionFieldId: choice?.fieldId ?? null, optionValue: choice?.value ?? null }
          : entry,
      ),
    );
    invalidateHistory();
  }

  // ---------------------------------------------------------------------------
  // Save and copy
  // ---------------------------------------------------------------------------

  async function handleSave() {
    if (isSaving || isLoading || !meta || notFound) return;
    setPageError(null);
    setCustomFieldErrors({});
    const fail = (message: string, where?: CardTab) => {
      setPageError(message);
      if (where) setTab(where);
    };

    if (!form.name.trim()) return fail(isService ? "Впишите название услуги." : "Название товара не должно быть пустым.", "main");
    if (!form.categoryId || !categories.some((category) => category.id === form.categoryId)) {
      return fail("Выберите категорию товара.", "main");
    }
    const barcodeError = variants.enabled || isService ? null : barcodeProblem(cleanBarcode(form.barcode));
    if (barcodeError) return fail(barcodeError, "main");
    if (!validateCustomFields()) return fail("Проверьте характеристики: отмеченные поля.", "main");
    const variantsError = isService ? null : variantsProblem(variants, variantFields);
    if (variantsError) return fail(variantsError, "variants");
    if (form.shortDescription.trim().length > MAX_SHORT_DESCRIPTION_LENGTH) {
      return fail(`Краткое описание — не длиннее ${MAX_SHORT_DESCRIPTION_LENGTH} символов.`, "main");
    }
    if (form.description.trim().length > MAX_DESCRIPTION_LENGTH) {
      return fail("Полное описание — не длиннее 20 000 символов.", "description");
    }
    const slug = form.slug.trim().toLowerCase();
    if (slug && (slug.length > MAX_SLUG_LENGTH || !SLUG_PATTERN.test(slug))) {
      return fail("Адрес страницы: латинские буквы, цифры и дефисы, например chaynik-elektricheskiy.", "seo");
    }
    if (form.seoTitle.trim().length > MAX_SEO_TITLE_LENGTH) return fail("SEO-заголовок — не длиннее 120 символов.", "seo");
    if (form.seoDescription.trim().length > MAX_SEO_DESCRIPTION_LENGTH) {
      return fail("SEO-описание — не длиннее 300 символов.", "seo");
    }
    const askMarkPlace = ASK_MARK_FIELDS.find((item) => form[item.key].includes(AI_ASK_MARK));
    if (askMarkPlace) {
      fail(`В тексте осталось «${AI_ASK_MARK}»: впишите, чего не знал ИИ, или удалите эту строку.`);
      showAskMark();
      return;
    }

    setIsSaving(true);
    try {
      // One transaction on the server: the product row, keywords, characteristics and variants.
      const result = await saveProduct({
        productId: isEdit ? (productId ?? null) : null,
        name: form.name,
        // Empty: the server gives the company's next SKU.
        sku: form.sku.trim().toUpperCase(),
        categoryId: form.categoryId,
        price: form.price,
        stock: isService ? 0 : form.stock,
        // Variants carry their own barcodes; a service keeps the code it was given.
        barcode: variants.enabled || isService ? undefined : cleanBarcode(form.barcode),
        status: form.status,
        shortDescription: form.shortDescription,
        description: form.description,
        compareAtPrice: form.compareAtPrice.trim() === "" ? null : form.compareAtPrice,
        slug,
        seoTitle: form.seoTitle,
        seoDescription: form.seoDescription,
        keywords,
        showInApi: visibility.forBot && botAllowed(form.status),
        showOnSite: visibility.onSite,
        customValues: customFieldValues,
        variants: isService ? null : variantsPayload(variants),
        kind: form.kind,
        priceAtSale: isService && form.priceAtSale,
        inSalesPercent: !isService || form.inSalesPercent,
      });
      if (!result.ok) return fail(result.error, tabForError(result.error));
      const saved = result.data;

      if (!isEdit) {
        const pending = media.filter((item) => item.source === "pending" && item.file);
        const mediaError = pending.length > 0 ? await uploadItems(pending, saved.id, saved.sku) : null;
        writeFlash(
          mediaError
            ? { error: `Товар сохранён, но не все файлы загрузились. ${mediaError}` }
            : { notice: [isService ? "Услуга создана." : "Товар создан.", ...saved.notes].join(" ") },
        );
        router.replace(`/dashboard/products/${saved.id}/edit`);
        return;
      }

      await loadData(true);
      invalidateHistory();
      setAiUndo(null);
      showNotice(["Сохранено.", ...saved.notes].join(" "));
    } catch (error) {
      logAppError("Product card save error", error);
      setPageError(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDuplicate() {
    if (!productId || duplicating) return;
    if (
      isDirty &&
      !window.confirm("Копия возьмёт сохранённую версию товара, а несохранённые изменения пропадут. Продолжить?")
    ) {
      return;
    }
    setDuplicating(true);
    const result = await duplicateProduct(productId);
    if (!result.ok) {
      setDuplicating(false);
      setPageError(result.error);
      return;
    }
    writeFlash({ notice: "Создана копия-черновик: проверьте название, цену и фото" });
    router.push(`/dashboard/products/${result.data.id}/edit`);
  }

  // ---------------------------------------------------------------------------
  // What the passport and the tabs show
  // ---------------------------------------------------------------------------

  const priceValue = form.price.trim() ? parseMoney(form.price) : null;
  const oldPriceValue = form.compareAtPrice.trim() ? parseMoney(form.compareAtPrice) : null;
  const discount = discountLabel(priceValue, oldPriceValue);
  const savedStock = Math.round(Object.values(liveStock).reduce((sum, value) => sum + value, 0) * 1000) / 1000;
  const totalStock = variants.enabled
    ? variantsTotalStock(variants, liveStock)
    : isEdit
      ? savedStock
      : (parseQuantity(form.stock) ?? 0);
  const photos = media.filter((item) => item.type === "photo");
  const videoCount = media.length - photos.length;
  const mainId = mainPhotoId(media);
  const mainPhoto = media.find((item) => item.id === mainId) ?? null;
  const hero = media.find((item) => item.id === heroId) ?? mainPhoto ?? media[0] ?? null;
  const forBot = visibility.forBot && botAllowed(form.status);
  const stockLine = isService ? "Услуга" : totalStock > 0 ? `В наличии: ${formatQuantity(totalStock)} шт` : "Нет в наличии";
  const variantChoices: MediaVariantChoice[] = variants.enabled
    ? variants.axes.flatMap((axis) => {
        const field = customFieldDefinitions.find((item) => item.id === axis);
        return (variants.values[axis] ?? []).map((value) => ({ fieldId: axis, fieldName: field?.name ?? "Вариант", value }));
      })
    : [];
  const emptyOwnField = ownFields.find(
    (field) => field.field_type !== "boolean" && isEmptyCustomFieldValue(field, customFieldValues[field.id]),
  );
  const aiReady = meta?.ai === "ready";
  const openAiDefault = aiReady ? () => openAi() : undefined;
  const completeness: CompletenessItem[] = [
    { key: "photo", done: photos.length > 0, todo: "Нет фото", action: "Фото", tab: "media" },
    // A service whose price the cashier types needs no price in the card.
    { key: "price", done: (priceValue ?? 0) > 0 || (isService && form.priceAtSale), todo: "Не указана цена", action: "Цена", tab: "main" },
    {
      key: "short",
      done: form.shortDescription.trim().length > 0,
      todo: "Нет краткого описания",
      action: "Написать",
      tab: "main",
      ai: openAiDefault,
    },
    {
      key: "description",
      done: form.description.trim().length > 0,
      todo: "Нет полного описания",
      action: "Описание",
      tab: "description",
      ai: openAiDefault,
    },
    ...(ownFields.some((field) => field.field_type !== "boolean")
      ? [
          {
            key: "fields",
            done: !emptyOwnField,
            todo: emptyOwnField ? `Не заполнено «${emptyOwnField.name}»` : "",
            action: "Заполнить",
            tab: "main" as const,
          },
        ]
      : []),
    {
      key: "keywords",
      done: keywords.length >= MIN_KEYWORDS,
      todo: "Мало ключевых слов",
      action: "Добавить",
      tab: "main",
      ai: openAiDefault,
    },
  ];

  const askMarks = countAskMarks(form.shortDescription, form.description, form.seoTitle, form.seoDescription);
  const aiContext: AiCardContext = {
    name: form.name,
    categoryId: form.categoryId,
    categoryLabel: categoryPath.join(" › "),
    characteristics: [
      ...ownFields.flatMap((field) => {
        const value = customFieldValues[field.id];
        if (field.field_type === "boolean") return value === true ? [{ name: field.name, value: "да" }] : [];
        const text = String(value ?? "").trim();
        return text ? [{ name: field.name, value: field.unit ? `${text} ${field.unit}` : text }] : [];
      }),
      ...(variants.enabled
        ? variants.axes.flatMap((axis) => {
            const values = variants.values[axis] ?? [];
            const field = customFieldDefinitions.find((item) => item.id === axis);
            return field && values.length > 0 ? [{ name: field.name, value: values.join(", ") }] : [];
          })
        : []),
    ],
    price: priceValue !== null ? formatMoney(priceValue, currency) : "",
    compareAtPrice: discount && oldPriceValue !== null ? formatMoney(oldPriceValue, currency) : "",
    photoUrl: mainPhoto?.type === "photo" ? (mainPhoto.previewUrl ?? mainPhoto.fullUrl ?? null) : null,
    current: {
      short: form.shortDescription,
      description: form.description,
      keywords,
      seoTitle: form.seoTitle,
      seoDescription: form.seoDescription,
    },
  };

  const tabs: Array<{ id: CardTab; label: string; count?: number; warn?: boolean }> = [
    { id: "main", label: "Основное", warn: Object.values(customFieldErrors).some(Boolean) },
    // A service has neither variants nor stock.
    ...(isService ? [] : [{ id: "variants" as const, label: "Варианты", count: variants.enabled ? rows.length : undefined }]),
    ...(!isService && isEdit && meta?.stock.view ? [{ id: "stock" as const, label: "Склад" }] : []),
    { id: "description", label: "Описание", warn: !form.description.trim() },
    { id: "media", label: "Фото и видео", count: media.length || undefined, warn: photos.length === 0 },
    { id: "seo", label: "Сайт и SEO" },
    { id: "preview", label: "Как видит клиент" },
    ...(canViewHistory ? [{ id: "history" as const, label: "История" }] : []),
  ];

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (isLoading && !meta) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Загрузка карточки товара…
      </div>
    );
  }

  if (!meta || notFound) {
    return (
      <Card className="mx-auto mt-8 max-w-lg p-6 text-center">
        <p className="text-sm text-red-700">{notFound ? "Товар не найден в текущей компании." : pageError}</p>
        <Button asChild variant="outline" className="mt-4">
          <Link href="/dashboard/products">К списку товаров</Link>
        </Button>
      </Card>
    );
  }

  const title = form.name.trim() || (isService ? (isEdit ? "Услуга без названия" : "Новая услуга") : isEdit ? "Товар без названия" : "Новый товар");
  const skuShown = form.sku || (isEdit ? "" : meta.nextSku ? `${meta.nextSku} (будет присвоен)` : "");
  const slugValue = form.slug.trim().toLowerCase();
  const slugError =
    slugValue && (slugValue.length > MAX_SLUG_LENGTH || !SLUG_PATTERN.test(slugValue))
      ? "Только латинские буквы, цифры и дефис между ними, до 100 символов."
      : null;
  const shortLength = form.shortDescription.trim().length;

  return (
    <div className="space-y-4">
      {/* Sticky bar: name, status, neighbours, Save. */}
      <div className="sticky top-[var(--shell-top,0px)] z-10 -mx-4 -mt-4 border-b bg-slate-50/95 px-4 py-2.5 backdrop-blur md:-mx-6 md:px-6 lg:-mt-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 sm:gap-x-4">
          <div className="min-w-0 flex-1 basis-56">
            <nav aria-label="Путь" className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <Link href="/dashboard/products" className="shrink-0 hover:text-primary">
                Товары
              </Link>
              {categoryPath.length > 0 ? <span className="truncate">› {categoryPath.join(" › ")}</span> : null}
            </nav>
            <h1 className="truncate text-lg font-semibold leading-tight md:text-xl">{title}</h1>
            <p className="truncate text-xs text-muted-foreground">
              <span className="font-mono">{skuShown}</span>
              {isService ? `${skuShown ? " · " : ""}услуга` : ""}
              {!isService && variants.enabled && rows.length > 0
                ? `${skuShown ? " · " : ""}${rows.length} ${plural(rows.length, ["вариант", "варианта", "вариантов"])}`
                : ""}
            </p>
          </div>
          <StatusSegment value={form.status} disabled={isSaving} onChange={(status) => updateForm("status", status)} />
          <div className="ml-auto flex items-center gap-2">
            {isEdit ? (
              <div className="hidden items-center gap-1 sm:flex">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  title="Предыдущий товар списка"
                  aria-label="Предыдущий товар списка"
                  disabled={!neighbours.previousId}
                  onClick={() => goToProduct(neighbours.previousId)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  title="Следующий товар списка"
                  aria-label="Следующий товар списка"
                  disabled={!neighbours.nextId}
                  onClick={() => goToProduct(neighbours.nextId)}
                >
                  <ChevronRight />
                </Button>
              </div>
            ) : null}
            {notice ? (
              <span role="status" className="inline-flex items-center gap-1 text-sm font-medium text-emerald-700">
                <Check className="size-4" />
                {notice}
              </span>
            ) : null}
            <Button
              type="button"
              className="px-3 sm:px-4"
              onClick={() => void handleSave()}
              disabled={isSaving || isLoading}
              title={isDirty ? "Есть несохранённые изменения" : undefined}
            >
              {isSaving ? (
                <Loader2 className="animate-spin" />
              ) : isDirty ? (
                <span className="size-2 rounded-full bg-amber-300" aria-hidden />
              ) : (
                <Save />
              )}
              Сохранить
              {isDirty ? <span className="sr-only">(есть несохранённые изменения)</span> : null}
              <kbd className="hidden rounded bg-white/20 px-1.5 py-0.5 font-sans text-[10px] font-medium md:inline">
                Ctrl+S
              </kbd>
            </Button>
          </div>
        </div>
      </div>

      {pageError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <span className="min-w-0 flex-1">{pageError}</span>
          <button type="button" aria-label="Скрыть ошибку" className="shrink-0" onClick={() => setPageError(null)}>
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      {aiUndo ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-violet-100 bg-violet-50 px-4 py-2.5 text-sm text-violet-950">
          <Sparkles className="size-4 shrink-0 text-violet-600" />
          <span className="min-w-0 flex-1 basis-64">
            Вставлено из черновика ИИ: {aiUndo.summary}. Проверьте и сохраните.
          </span>
          <Button type="button" variant="outline" size="sm" className="bg-white" onClick={undoAi}>
            <Undo2 />
            Отменить вставку
          </Button>
        </div>
      ) : null}

      {aiUnchecked && !aiUndo ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-2.5 text-sm text-violet-950">
          <Sparkles className="size-4 shrink-0 text-violet-600" />
          <span className="min-w-0 flex-1 basis-64">
            <b>✦ ИИ · проверить.</b> Тексты товара написал ИИ: прочитайте краткое описание и ключевые слова на
            вкладке «Основное», полное — на «Описание». Сохранение карточки тоже снимает метку.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-white"
            disabled={isCheckingAi || !productId}
            onClick={() => void markAiChecked()}
          >
            {isCheckingAi ? <Loader2 className="animate-spin" /> : <Check />}
            Проверено
          </Button>
        </div>
      ) : null}

      {askMarks > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
          <AlertTriangle className="size-4 shrink-0 text-amber-600" />
          <span className="min-w-0 flex-1 basis-64">
            В тексте есть <b>{AI_ASK_MARK}</b> ({askMarks}) — впишите, чего не знал ИИ, или удалите эту строку. До этого
            карточка не сохранится.
          </span>
          <Button type="button" variant="outline" size="sm" className="bg-white" onClick={showAskMark}>
            Показать
          </Button>
        </div>
      ) : null}

      {/* Two columns from 1360 px, where the tab card fits all its tabs and tables next to the passport.
          Narrower, the fields come first: the tab card, then the passport blocks under it
          (photo on the left, the rest on the right from 768; one column on a phone).
          The ranges do not overlap, so the order of the generated CSS does not matter. */}
      <div className="grid items-start gap-4 md:max-[1359px]:grid-cols-[minmax(0,300px)_minmax(0,1fr)] md:max-[1359px]:grid-rows-[auto_auto_1fr] min-[1360px]:max-[1439px]:grid-cols-[288px_minmax(0,1fr)] min-[1440px]:max-2xl:grid-cols-[300px_minmax(0,1fr)] 2xl:grid-cols-[340px_minmax(0,1fr)]">
        {/* Passport: what matters at a glance. */}
        <aside className="max-[1359px]:contents min-[1360px]:space-y-4">
          <section className="overflow-hidden rounded-lg border bg-white shadow-soft md:max-[1359px]:row-span-2">
            <div
              className={cn(
                "relative bg-slate-50",
                media.length > 0 ? "aspect-[4/3] min-[1360px]:aspect-square" : "aspect-[5/3]",
              )}
            >
              {hero?.type === "photo" && (hero.fullUrl || hero.previewUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img alt={form.name} src={hero.fullUrl ?? hero.previewUrl} className="size-full object-contain" />
              ) : hero?.type === "video" ? (
                <button
                  type="button"
                  className="flex size-full items-center justify-center text-blue-700"
                  onClick={() => setTab("media")}
                  aria-label="Видео товара"
                >
                  <Play className="size-10" />
                </button>
              ) : (
                <button
                  type="button"
                  className="flex size-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground hover:text-primary"
                  onClick={() => setTab("media")}
                >
                  <ImageIcon className="size-10" />
                  Добавить фото
                </button>
              )}
              {hero && hero.id === mainId ? (
                <span className="absolute left-2 top-2 rounded bg-primary px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground">
                  Главное фото
                </span>
              ) : null}
              {media.length > 0 ? (
                <span className="absolute bottom-2 right-2 rounded bg-slate-900/60 px-1.5 py-0.5 text-[11px] text-white">
                  {photos.length} фото{videoCount > 0 ? ` · ${videoCount} видео` : ""}
                </span>
              ) : null}
            </div>
            {media.length > 0 ? (
              <div className="flex gap-1.5 overflow-x-auto border-t p-2">
                {media.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setHeroId(item.id)}
                    aria-label={item.name}
                    className={cn(
                      "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-slate-100 text-blue-700",
                      hero?.id === item.id && "ring-2 ring-primary",
                    )}
                  >
                    {item.type === "photo" && item.previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img alt="" src={item.previewUrl} className="size-full object-cover" />
                    ) : (
                      <Play className="size-4" />
                    )}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setTab("media")}
                  aria-label="Фото и видео"
                  title="Фото и видео"
                  className="flex size-12 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground hover:text-primary"
                >
                  <Plus className="size-4" />
                </button>
              </div>
            ) : null}
            <div className="space-y-3 border-t p-4">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className={cn("font-semibold", isService && form.priceAtSale && !priceValue ? "text-lg" : "text-2xl")}>
                  {isService && form.priceAtSale && !priceValue
                    ? "Цену вводит кассир"
                    : priceValue !== null
                      ? formatMoney(priceValue, currency)
                      : "Цена не указана"}
                </span>
                {discount && oldPriceValue !== null ? (
                  <>
                    <s className="text-sm text-muted-foreground">{formatAmount(oldPriceValue)}</s>
                    <span className="rounded bg-red-50 px-1.5 text-xs font-medium text-red-600">{discount}</span>
                  </>
                ) : null}
              </div>
              {isService ? (
                <p className="flex items-start gap-2 text-sm text-muted-foreground">
                  <ConciergeBell className="mt-0.5 size-4 shrink-0 text-violet-600" />
                  <span>
                    <b className="font-medium text-foreground">Услуга.</b> Остатка нет: продаётся в кассе и в заказах
                    {form.priceAtSale ? ", цену каждый раз вводит кассир" : " по цене из карточки"}.
                  </span>
                </p>
              ) : (
              <div className="space-y-1.5 text-sm">
                <div className="flex items-center justify-between font-medium">
                  <span>Остаток</span>
                  <span className="tabular-nums">{formatQuantity(totalStock)} шт</span>
                </div>
                {rows.slice(0, PASSPORT_VARIANT_ROWS).map((row) => {
                  const stock = variantRowStock(row.data, liveStock);
                  return (
                    <div key={row.key} className="flex items-center gap-2 text-muted-foreground">
                      <span className="min-w-0 flex-1 truncate">{variantLabel(row.options, variants.axes)}</span>
                      {!row.data.isActive ? (
                        <span className="rounded bg-slate-100 px-1 text-[11px]">не продаётся</span>
                      ) : stock <= 0 ? (
                        <span className="rounded bg-amber-50 px-1 text-[11px] text-amber-700">нет в наличии</span>
                      ) : null}
                      <span className="tabular-nums text-foreground">{formatQuantity(stock)}</span>
                    </div>
                  );
                })}
                {rows.length > PASSPORT_VARIANT_ROWS ? (
                  <button type="button" className="text-xs text-primary hover:underline" onClick={() => setTab("variants")}>
                    и ещё {rows.length - PASSPORT_VARIANT_ROWS} — все варианты
                  </button>
                ) : null}
              </div>
              )}
            </div>
          </section>

          <CompletenessCard items={completeness} onGo={setTab} />

          {/* On a phone the two switches follow the fields at once, before the photo. */}
          <section className="space-y-2 rounded-lg border bg-white p-4 shadow-soft max-md:-order-1">
            <CheckFlag
              label="На сайте"
              note="Показывать на сайте магазина"
              checked={visibility.onSite}
              onChange={(checked) => setVisibility((current) => ({ ...current, onSite: checked }))}
            />
            <CheckFlag
              label="Для бота"
              note={
                botAllowed(form.status)
                  ? isService
                    ? "Бот называет услугу и её цену клиентам в чатах"
                    : "Бот предлагает товар клиентам в чатах"
                  : "Черновик и скрытую карточку бот не видит"
              }
              checked={forBot}
              disabled={!botAllowed(form.status)}
              onChange={(checked) => setVisibility((current) => ({ ...current, forBot: checked }))}
            />
            {isEdit && productId ? (
              <div className="flex flex-wrap gap-2 pt-1">
                {isService ? null : (
                  <Button asChild type="button" variant="outline" size="sm" className="flex-1 px-2">
                    <Link href={`/print/labels?products=${productId}`} target="_blank" rel="noopener">
                      <Printer />
                      Этикетки
                    </Link>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-1 px-2"
                  disabled={duplicating}
                  title="Новый черновик с теми же данными, без фото и остатков"
                  onClick={() => void handleDuplicate()}
                >
                  {duplicating ? <Loader2 className="animate-spin" /> : <Copy />}
                  Дублировать
                </Button>
              </div>
            ) : null}
          </section>
        </aside>

        {/* Tabs: one topic at a time. Between 1360 and 1440 the tabs are a little tighter, so all of them fit. */}
        <Card className="min-w-0 overflow-hidden max-[1359px]:order-first md:max-[1359px]:col-span-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5">
            <span className="text-sm font-medium">Что это</span>
            <div role="radiogroup" aria-label="Что это" className="inline-flex rounded-lg border bg-white p-0.5 shadow-sm">
              {KINDS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={form.kind === id}
                  disabled={isSaving}
                  onClick={() => chooseKind(id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60",
                    form.kind === id && (id === "service" ? "bg-violet-50 text-violet-700 hover:text-violet-700" : "bg-blue-50 text-blue-700 hover:text-blue-700"),
                  )}
                >
                  <Icon className="size-4" />
                  {label}
                </button>
              ))}
            </div>
            <span className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
              {isService
                ? "У услуги нет остатка, вариантов и штрих-кода: её продают в кассе и в заказах, а склад её не видит."
                : "Товар лежит на складе: у него есть остаток, а у вариантов — свои штрих-коды."}
            </span>
          </div>
          <div role="tablist" aria-label="Разделы карточки" className="flex gap-0.5 overflow-x-auto border-b px-2 [scrollbar-width:none] min-[1360px]:max-[1439px]:gap-0 [&::-webkit-scrollbar]:hidden">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`card-tab-${item.id}`}
                aria-selected={tab === item.id}
                aria-controls="card-tab-panel"
                onClick={() => setTab(item.id)}
                className={cn(
                  "relative shrink-0 scroll-mt-28 whitespace-nowrap px-2.5 py-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground min-[1360px]:max-[1439px]:px-1.5 min-[1360px]:max-[1439px]:text-[13px] min-[1440px]:max-2xl:px-2",
                  tab === item.id &&
                    "text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary hover:text-primary",
                )}
              >
                {item.label}
                {item.count !== undefined ? (
                  <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{item.count}</span>
                ) : null}
                {item.warn ? (
                  <span className="ml-1.5 inline-block size-1.5 rounded-full bg-amber-500 align-middle" aria-label="не заполнено" />
                ) : null}
              </button>
            ))}
          </div>

          <div
            role="tabpanel"
            id="card-tab-panel"
            aria-labelledby={`card-tab-${tab}`}
            className={cn(tab === "variants" ? "p-0" : "p-4 md:p-5")}
          >
            {tab === "main" ? (
              <div className="space-y-5">
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="name">Название</FieldLabel>
                    <Input
                      id="name"
                      value={form.name}
                      placeholder={isService ? "Например: Доставка по городу" : "Например: Чайник электрический 1,7 л"}
                      onChange={(event) => updateForm("name", event.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="category">Категория</FieldLabel>
                    <CategoryPicker
                      mode="field"
                      id="category"
                      categories={categories}
                      value={form.categoryId}
                      onChange={(next) => updateForm("categoryId", next)}
                      canManage={meta.canCreateCategories}
                      disabled={categories.length === 0 && !meta.canCreateCategories}
                      // Only the list changes: what is typed in the card stays as it is.
                      onCreated={(category) =>
                        setMeta((current) => (current ? { ...current, categories: [...current.categories, category] } : current))
                      }
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="sku">Артикул</FieldLabel>
                    <Input
                      id="sku"
                      className="font-mono"
                      value={form.sku}
                      placeholder={meta.nextSku ? `Автоматически: ${meta.nextSku}` : "Автоматически"}
                      onChange={(event) => updateForm("sku", event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {!isService && variants.enabled
                        ? "Основа для артикулов вариантов."
                        : "Пусто — следующий номер по настройкам. Можно вписать свой."}
                    </p>
                  </div>
                  <div className={cn("space-y-1.5", isService && "hidden")}>
                    <FieldLabel htmlFor="barcode">Штрих-код</FieldLabel>
                    {variants.enabled ? (
                      <>
                        <Input id="barcode" value="" placeholder="У каждого варианта свой" disabled />
                        <p className="text-xs text-muted-foreground">Штрих-коды — на вкладке «Варианты».</p>
                      </>
                    ) : (
                      <>
                        <Input
                          id="barcode"
                          className={cn(
                            "font-mono",
                            barcodeProblem(cleanBarcode(form.barcode)) && "border-red-300 focus-visible:ring-red-300",
                          )}
                          inputMode="numeric"
                          value={form.barcode}
                          placeholder="Присвоится при сохранении"
                          onChange={(event) => updateForm("barcode", event.target.value)}
                        />
                        <p
                          className={cn(
                            "text-xs",
                            barcodeProblem(cleanBarcode(form.barcode)) ? "text-red-600" : "text-muted-foreground",
                          )}
                        >
                          {barcodeProblem(cleanBarcode(form.barcode)) ??
                            "Пусто — свой код магазина. Есть заводской — впишите или отсканируйте его."}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="price">Цена</FieldLabel>
                    <div className="relative">
                      <Input
                        id="price"
                        inputMode="decimal"
                        className="pr-12"
                        value={form.price}
                        placeholder="0"
                        onChange={(event) => updateForm("price", event.target.value)}
                      />
                      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
                        {currencyLabel(currency)}
                      </span>
                    </div>
                    {isService ? (
                      form.priceAtSale ? (
                        <p className="text-xs text-muted-foreground">Подсказка кассиру: можно оставить пустой.</p>
                      ) : null
                    ) : variants.enabled ? (
                      <p className="text-xs text-muted-foreground">У варианта может быть своя цена.</p>
                    ) : null}
                  </div>
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="compare-at-price">Старая цена</FieldLabel>
                    <div className="relative">
                      <Input
                        id="compare-at-price"
                        inputMode="decimal"
                        className="pr-14"
                        value={form.compareAtPrice}
                        placeholder="Без скидки"
                        onChange={(event) => updateForm("compareAtPrice", event.target.value)}
                      />
                      {discount ? (
                        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-medium text-red-600">
                          {discount}
                        </span>
                      ) : null}
                    </div>
                    <p
                      className={cn(
                        "text-xs",
                        oldPriceValue !== null && priceValue !== null && oldPriceValue > 0 && !discount
                          ? "text-amber-700"
                          : "text-muted-foreground",
                      )}
                    >
                      {oldPriceValue !== null && priceValue !== null && oldPriceValue > 0 && !discount
                        ? "Не выше цены — скидка не покажется."
                        : "Зачёркнутая цена для скидки."}
                    </p>
                  </div>
                  <div className={cn("col-span-2 space-y-1.5 sm:col-span-1", isService && "hidden")}>
                    <FieldLabel htmlFor="stock">{isEdit || variants.enabled ? "Остаток" : "Начальный остаток"}</FieldLabel>
                    {isEdit || variants.enabled ? (
                      <>
                        <div className="flex flex-wrap gap-2">
                          <Input id="stock" value={`${formatQuantity(totalStock)} шт`} disabled className="min-w-20 flex-1" />
                          {isEdit && meta.stock.view ? (
                            <Button type="button" variant="outline" onClick={() => setTab("stock")}>
                              {meta.stock.adjust ? "Поправить" : "По точкам"}
                            </Button>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {variants.enabled && !isEdit
                            ? "Сумма начальных остатков вариантов."
                            : "Меняется документами склада: приёмка, списание, инвентаризация."}
                        </p>
                      </>
                    ) : meta.stock.initial ? (
                      <>
                        <Input
                          id="stock"
                          inputMode="decimal"
                          value={form.stock}
                          placeholder="0"
                          onChange={(event) => updateForm("stock", event.target.value)}
                        />
                        <p className="text-xs text-muted-foreground">Оприходуется на основную точку при сохранении.</p>
                      </>
                    ) : (
                      <>
                        <Input id="stock" value="0 шт" disabled />
                        <p className="text-xs text-muted-foreground">Остаток внесут документом склада после сохранения.</p>
                      </>
                    )}
                  </div>
                </div>

                {isService ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <CheckFlag
                      label="Цену вводит кассир"
                      note="Для услуг, где сумма каждый раз своя: ремонт, доставка по расстоянию. Без галочки цена всегда из карточки."
                      checked={form.priceAtSale}
                      onChange={(checked) => updateForm("priceAtSale", checked)}
                    />
                    <CheckFlag
                      label="Считать в проценте продавца"
                      note="Услуга войдёт в продажи, с которых сотруднику платится процент."
                      checked={form.inSalesPercent}
                      onChange={(checked) => updateForm("inSalesPercent", checked)}
                    />
                  </div>
                ) : null}

                <hr />

                <section className="space-y-3">
                  <h3 className="text-sm font-semibold">
                    Характеристики{" "}
                    {categoryPath.length > 0 ? (
                      <span className="font-normal text-muted-foreground">
                        категории «{categoryPath[categoryPath.length - 1]}»
                      </span>
                    ) : null}
                  </h3>
                  {ownFields.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {customFieldDefinitions.length === 0
                        ? "Характеристики пока не настроены."
                        : "У этой категории нет своих характеристик."}
                    </p>
                  ) : (
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {ownFields.map((field) => {
                        const inputId = `custom-field-${field.id}`;
                        const error = customFieldErrors[field.id];
                        const value = customFieldValues[field.id];
                        const empty = field.field_type !== "boolean" && isEmptyCustomFieldValue(field, value);
                        return (
                          <div key={field.id} className="space-y-1.5">
                            <FieldLabel htmlFor={inputId}>
                              <span>
                                {field.name}
                                {field.is_required ? <span className="text-red-600"> *</span> : null}
                                {field.unit && ["number", "text"].includes(field.field_type) ? (
                                  <span className="font-normal text-muted-foreground">, {field.unit}</span>
                                ) : null}
                              </span>
                              {empty && !error ? (
                                <span className="text-xs font-normal text-amber-600">не заполнено</span>
                              ) : null}
                            </FieldLabel>
                            {field.field_type === "text" ? (
                              <Input
                                id={inputId}
                                value={String(value ?? "")}
                                onChange={(event) => updateCustomField(field.id, event.target.value)}
                              />
                            ) : null}
                            {field.field_type === "number" ? (
                              <Input
                                id={inputId}
                                type="number"
                                value={String(value ?? "")}
                                onChange={(event) => updateCustomField(field.id, event.target.value)}
                              />
                            ) : null}
                            {field.field_type === "select" ? (
                              <select
                                id={inputId}
                                className={selectClassName}
                                value={String(value ?? "")}
                                onChange={(event) => updateCustomField(field.id, event.target.value)}
                              >
                                <option value="">Выберите значение</option>
                                {getFieldOptions(field).map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                            {field.field_type === "boolean" ? (
                              <label className="flex h-10 cursor-pointer items-center justify-between gap-3 rounded-md border bg-white px-3 text-sm">
                                <span>Да</span>
                                <Switch
                                  id={inputId}
                                  checked={Boolean(value)}
                                  onCheckedChange={(checked) => updateCustomField(field.id, checked)}
                                />
                              </label>
                            ) : null}
                            {error ? <p className="text-xs text-red-600">{error}</p> : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {axisIds.size > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {variants.axes
                        .map((axis) => `«${customFieldDefinitions.find((field) => field.id === axis)?.name ?? "?"}»`)
                        .join(", ")}{" "}
                      — на вкладке «Варианты».
                    </p>
                  ) : null}
                </section>

                <hr />

                <section className="space-y-1.5">
                  <FieldLabel htmlFor="short-description">
                    <span>Краткое описание</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      для списка и ответа бота ·{" "}
                      <LengthCounter length={shortLength} max={MAX_SHORT_DESCRIPTION_LENGTH} />
                    </span>
                  </FieldLabel>
                  <Textarea
                    id="short-description"
                    rows={3}
                    className="min-h-0"
                    value={form.shortDescription}
                    placeholder="Одна-две фразы: чем товар хорош и кому подойдёт."
                    onChange={(event) => updateForm("shortDescription", event.target.value)}
                  />
                </section>

                <section className="space-y-2">
                  <FieldLabel htmlFor="keyword-input">
                    <span>Ключевые слова</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      как клиенты называют товар своими словами
                    </span>
                  </FieldLabel>
                  <div className="flex flex-wrap items-center gap-2">
                    {keywords.map((keyword) => (
                      <span
                        key={keyword}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                      >
                        {keyword}
                        <button
                          type="button"
                          className="rounded-sm hover:text-blue-900"
                          onClick={() => setKeywords((current) => current.filter((item) => item !== keyword))}
                          aria-label={`Удалить «${keyword}»`}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                    <div className="flex min-w-[220px] flex-1 gap-2">
                      <Input
                        id="keyword-input"
                        className="h-8"
                        value={keywordInput}
                        placeholder="Добавить слово"
                        onChange={(event) => {
                          const value = event.target.value;
                          if (/[,;]/.test(value)) addKeywords(value);
                          else setKeywordInput(value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addKeywords(keywordInput);
                          }
                        }}
                        onBlur={() => addKeywords(keywordInput)}
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        className="size-8"
                        onClick={() => addKeywords(keywordInput)}
                        aria-label="Добавить ключевое слово"
                      >
                        <Plus />
                      </Button>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">Enter или запятая — добавить слово.</p>
                </section>
              </div>
            ) : null}

            {tab === "variants" ? (
              <ProductVariantsCard
                className="rounded-none border-0 shadow-none"
                fields={variantFields}
                state={variants}
                onChange={setVariants}
                onTurnOff={(total) => updateForm("stock", String(total))}
                baseSku={form.sku || meta.nextSku}
                variantSkuMode={meta.variantSkuMode}
                basePrice={form.price}
                simpleStock={isEdit ? String(savedStock) : "0"}
                canAddValues={meta.canAddOptionValues}
                liveStock={liveStock}
                canSetInitialStock={meta.stock.initial}
                disabled={isSaving}
              />
            ) : null}

            {tab === "stock" && isEdit && productId ? (
              <ProductStockTab
                productId={productId}
                onChanged={(stockVariants, text) => {
                  setLiveStock(Object.fromEntries(stockVariants.map((variant) => [variant.variantId, variant.total])));
                  invalidateHistory();
                  showNotice(text);
                }}
              />
            ) : null}

            {tab === "description" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <h3 className="text-sm font-semibold">Полное описание</h3>
                    <p className="text-xs text-muted-foreground">
                      Для страницы товара на сайте и подробного ответа бота. Краткое описание — на вкладке «Основное».
                    </p>
                  </div>
                  {meta.ai ? (
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(
                        "shrink-0",
                        meta.ai === "ready"
                          ? "border-violet-200 bg-violet-50 font-semibold text-violet-700 hover:bg-violet-100 hover:text-violet-800"
                          : "text-muted-foreground",
                      )}
                      title={meta.ai === "ready" ? "Черновик описания, ключевых слов и SEO" : AI_NOT_CONNECTED}
                      onClick={() => openAi()}
                    >
                      <Sparkles />
                      {meta.ai === "ready" ? "Написать с ИИ" : "ИИ не подключён"}
                    </Button>
                  ) : null}
                </div>
                <RichTextEditor
                  id="description"
                  value={form.description}
                  maxLength={MAX_DESCRIPTION_LENGTH}
                  onChange={(value) => updateForm("description", value)}
                />
              </div>
            ) : null}

            {tab === "media" ? (
              <ProductMediaTab
                media={media}
                variantChoices={variantChoices}
                canTieVariants={isEdit}
                busy={mediaBusy || isSaving}
                onAddFiles={addFiles}
                onRemove={(item) => void removeMedia(item)}
                onReorder={(next) => void reorderMedia(next)}
                onSetVariant={(item, choice) => void setMediaVariant(item, choice)}
              />
            ) : null}

            {tab === "seo" ? (
              <div className="space-y-5">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="slug">Адрес страницы</FieldLabel>
                  <Input
                    id="slug"
                    className={cn("font-mono", slugError && "border-red-300 focus-visible:ring-red-300")}
                    value={form.slug}
                    placeholder={slugify(form.name) || "chaynik-elektricheskiy"}
                    onChange={(event) => updateForm("slug", event.target.value.toLowerCase().replace(/\s+/g, "-"))}
                  />
                  <p className={cn("text-xs", slugError ? "text-red-600" : "text-muted-foreground")}>
                    {slugError ?? "Латинские буквы, цифры и дефис. Пусто — адрес составится из названия."}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="seo-title">
                    <span>Заголовок для поисковиков</span>
                    <LengthCounter length={form.seoTitle.trim().length} max={MAX_SEO_TITLE_LENGTH} />
                  </FieldLabel>
                  <Input
                    id="seo-title"
                    value={form.seoTitle}
                    placeholder={form.name.trim() || "Как название товара"}
                    onChange={(event) => updateForm("seoTitle", event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="seo-description">
                    <span>Описание для поисковиков</span>
                    <LengthCounter length={form.seoDescription.trim().length} max={MAX_SEO_DESCRIPTION_LENGTH} />
                  </FieldLabel>
                  <Textarea
                    id="seo-description"
                    rows={3}
                    className="min-h-0"
                    value={form.seoDescription}
                    placeholder={form.shortDescription.trim() || "Как краткое описание товара"}
                    onChange={(event) => updateForm("seoDescription", event.target.value)}
                  />
                </div>
                <SeoSnippet
                  title={form.seoTitle.trim() || form.name.trim()}
                  slug={slugValue || slugify(form.name)}
                  description={
                    form.seoDescription.trim() ||
                    form.shortDescription.trim() ||
                    richTextToPlain(form.description).replace(/\s+/g, " ").slice(0, 160)
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Показ на сайте включается галочкой «На сайте». Пустые поля заполнятся из названия и описания.
                </p>
              </div>
            ) : null}

            {tab === "preview" ? (
              <ClientPreview
                data={
                  {
                    name: form.name.trim(),
                    price: priceValue,
                    oldPrice: oldPriceValue,
                    currency,
                    shortDescription: form.shortDescription.trim(),
                    descriptionHtml: renderRichText(form.description),
                    photoUrl: mainPhoto ? (mainPhoto.fullUrl ?? mainPhoto.previewUrl ?? null) : null,
                    photoCount: photos.length,
                    stockLine,
                    variantLines: variants.enabled
                      ? variants.axes.map(
                          (axis) =>
                            `${customFieldDefinitions.find((field) => field.id === axis)?.name ?? "Вариант"}: ${(
                              variants.values[axis] ?? []
                            ).join(", ")}`,
                        )
                      : [],
                    forBot,
                    onSite: visibility.onSite,
                    warnings: [
                      ...(!botAllowed(form.status)
                        ? ["Черновик и скрытый товар не видят ни бот, ни сайт. Выберите статус «Активен»."]
                        : []),
                      ...(botAllowed(form.status) && !visibility.forBot
                        ? ["Бот не предлагает этот товар: снята галочка «Для бота»."]
                        : []),
                      ...(!visibility.onSite ? ["На сайте товара нет: снята галочка «На сайте»."] : []),
                      ...(isDirty ? ["Показаны несохранённые изменения — клиенты увидят их после сохранения."] : []),
                    ],
                  } satisfies ClientPreviewData
                }
              />
            ) : null}

            {tab === "history" && canViewHistory ? (
              <HistoryList entries={history.entries} loading={history.loading || !history.loaded} error={history.error} />
            ) : null}
          </div>
        </Card>
      </div>

      {aiReady ? (
        <AiDescriptionDialog
          open={aiOpen}
          onOpenChange={setAiOpen}
          context={aiContext}
          initialParts={aiParts}
          onInsert={applyAi}
        />
      ) : null}
    </div>
  );
}
