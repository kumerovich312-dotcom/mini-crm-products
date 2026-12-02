"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import {
  CheckCircle2,
  CircleDashed,
  FileVideo,
  ImageIcon,
  Loader2,
  Play,
  Plus,
  Printer,
  Save,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from "lucide-react";

import {
  ProductVariantsCard,
  emptyVariantsState,
  variantsPayload,
  variantsProblem,
  variantsStateFromProduct,
  variantsTotalStock,
  type VariantsState,
} from "@/components/products/product-variants-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createId } from "@/lib/create-id";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { uploadMediaFile as storeMediaFile } from "@/lib/media-client";
import { cn } from "@/lib/utils";
import { categorySelectOptions, fieldAppliesToCategory } from "@/modules/catalog/category-tree";
import { barcodeProblem, cleanBarcode, formatQuantity } from "@/modules/catalog/variant-helpers";
import { getCurrentAccount } from "@/modules/company/account.actions";
import type { Category, CustomField, ProductCustomValue, ProductMedia, ProductStatus } from "@/types/database";

import {
  addProductMedia,
  getProductForEdit,
  getProductFormData,
  removeProductMedia,
  saveProduct,
} from "@/modules/catalog/product-form.actions";

const MEDIA_BUCKET = "product-media";
const MAX_PHOTO_SIZE = 20 * 1024 * 1024;
const MAX_VIDEO_SIZE = 300 * 1024 * 1024;
const MAX_PHOTOS = 10;
const MAX_VIDEOS = 3;
const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const VIDEO_MIME_TYPES = ["video/mp4", "video/quicktime"];
const PHOTO_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".heic"];
const VIDEO_EXTENSIONS = [".mp4", ".mov"];

type ProductFormMode = "new" | "edit";
type MediaStatus = "uploaded" | "processing" | "ready" | "failed";
type MediaType = "photo" | "video";

type MediaItem = {
  id: string;
  name: string;
  type: MediaType;
  size: string;
  status: MediaStatus;
  source: "existing" | "pending";
  error?: string;
  file?: File;
  previewUrl?: string;
  originalUrl?: string;
};

type ProductFormState = {
  name: string;
  sku: string;
  /** Barcode of a product without variants; empty: the shop's own EAN-13 is given on save. */
  barcode: string;
  categoryId: string;
  price: string;
  stock: string;
  status: ProductStatus;
  description: string;
};

type CustomFieldValue = string | boolean;
type CustomFieldValuesState = Record<string, CustomFieldValue>;

type VisibilityState = {
  showInApi: boolean;
};

const statusView: Record<MediaStatus, { label: string; className: string; icon: LucideIcon }> = {
  uploaded: {
    label: "uploaded",
    className: "bg-blue-50 text-blue-700",
    icon: CircleDashed,
  },
  processing: {
    label: "processing",
    className: "bg-amber-50 text-amber-700",
    icon: Loader2,
  },
  ready: {
    label: "ready",
    className: "bg-emerald-50 text-emerald-700",
    icon: CheckCircle2,
  },
  failed: {
    label: "failed",
    className: "bg-red-50 text-red-700",
    icon: XCircle,
  },
};

const selectClass = selectClassName;

function formatFileSize(size: number) {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }

  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function getFileExtension(fileName: string) {
  const dotIndex = fileName.lastIndexOf(".");

  return dotIndex === -1 ? "" : fileName.slice(dotIndex).toLowerCase();
}

function sanitizeStorageBase(value: string) {
  return value
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toUpperCase();
}

function createShortId() {
  const id = createId().replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

  return (id || Math.random().toString(36).slice(2)).slice(0, 6);
}

function createMediaStorageFileName(file: File, sku?: string) {
  const extension = getFileExtension(file.name) || (file.type === "image/png" ? ".png" : ".jpg");
  const base = sanitizeStorageBase(sku ?? "") || "media";

  return `${base}-${createShortId()}${extension}`;
}

function isSupportedFile(file: File, type: MediaType) {
  const extension = getFileExtension(file.name);

  if (type === "photo") {
    return PHOTO_MIME_TYPES.includes(file.type) || PHOTO_EXTENSIONS.includes(extension);
  }

  return VIDEO_MIME_TYPES.includes(file.type) || VIDEO_EXTENSIONS.includes(extension);
}

function getFileLimitError(file: File, type: MediaType) {
  if (!isSupportedFile(file, type)) {
    return type === "photo"
      ? "Формат фото не поддерживается. Разрешены jpg, jpeg, png, webp, heic."
      : "Формат видео не поддерживается. Разрешены mp4 и mov.";
  }

  if (type === "photo" && file.size > MAX_PHOTO_SIZE) {
    return "Фото слишком большое. Максимальный размер фото — 20 MB.";
  }

  if (type === "video" && file.size > MAX_VIDEO_SIZE) {
    return "Видео слишком большое. Максимальный размер видео — 300 MB.";
  }

  return null;
}

function getErrorField(error: unknown, field: "details" | "statusCode") {
  if (typeof error === "object" && error !== null && field in error) {
    return (error as Record<string, unknown>)[field];
  }

  return undefined;
}

function logMediaError({
  stage,
  file,
  path,
  error,
}: {
  stage: "storage_upload" | "product_media_insert";
  file: File;
  path: string;
  error: unknown;
}) {
  console.error("Product media upload error", {
    stage,
    fileName: file.name,
    fileSize: file.size,
    bucket: MEDIA_BUCKET,
    path,
    errorMessage: getErrorMessage(error),
    errorDetails: getErrorField(error, "details"),
    errorStatusCode: getErrorField(error, "statusCode"),
  });
}

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label className="text-sm font-medium text-foreground" htmlFor={htmlFor}>
      {children}
    </label>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start justify-between gap-4 rounded-lg border bg-white p-4",
        disabled && "cursor-not-allowed bg-slate-50 text-muted-foreground opacity-70",
      )}
    >
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="mt-1 block text-sm text-muted-foreground">{description}</span>
      </span>
      <Switch checked={checked} className="mt-1" disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}

function getFieldOptions(field: CustomField) {
  if (!Array.isArray(field.options)) {
    return [];
  }

  return field.options.filter((option): option is string => typeof option === "string");
}

function getCustomFieldInputId(field: CustomField) {
  return `custom-field-${field.id}`;
}

function isEmptyCustomFieldValue(field: CustomField, value: CustomFieldValue | undefined) {
  if (field.field_type === "boolean") {
    return value === undefined;
  }

  return String(value ?? "").trim() === "";
}

function getProductCustomValue(field: CustomField, row: ProductCustomValue): CustomFieldValue {
  if (field.field_type === "number") {
    return row.value_number === null ? "" : String(row.value_number);
  }

  if (field.field_type === "boolean") {
    return Boolean(row.value_boolean);
  }

  return row.value_text ?? "";
}

function mapProductMedia(row: ProductMedia): MediaItem {
  const mediaUrl = row.processed_url ?? row.original_url;

  return {
    id: row.id,
    name: row.file_name ?? "media",
    type: row.media_type,
    size: row.file_size_bytes ? formatFileSize(row.file_size_bytes) : "unknown",
    status: row.status,
    source: "existing",
    previewUrl: row.thumbnail_url ?? mediaUrl,
    originalUrl: row.original_url,
  };
}

export function ProductCardForm({
  mode,
  productId,
  initialCategoryId,
}: {
  mode: ProductFormMode;
  productId?: string;
  /** New products only: category to pre-select (an unknown id falls back to the first category). */
  initialCategoryId?: string;
}) {
  const router = useRouter();
  const isEdit = mode === "edit";
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const [categories, setCategories] = useState<Category[]>([]);
  const categoryOptions = useMemo(() => categorySelectOptions(categories), [categories]);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [keywordInput, setKeywordInput] = useState("");
  const [keywords, setKeywords] = useState<string[]>([]);
  const [customFieldDefinitions, setCustomFieldDefinitions] = useState<CustomField[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<CustomFieldValuesState>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [variants, setVariants] = useState<VariantsState>(emptyVariantsState);
  const [canAddOptionValues, setCanAddOptionValues] = useState(false);
  // The SKU a new product will get (a hint: the server gives the real one on save).
  const [nextSku, setNextSku] = useState("");
  const [variantSkuMode, setVariantSkuMode] = useState<"values" | "number">("values");
  // Characteristics the variants differ by have no value of their own on the product.
  const axisIds = useMemo(() => new Set(variants.enabled ? variants.axes : []), [variants]);
  const [isEditableProduct, setIsEditableProduct] = useState(!isEdit);
  const [form, setForm] = useState<ProductFormState>({
    name: "",
    sku: "",
    barcode: "",
    categoryId: "",
    price: "",
    stock: "0",
    status: isEdit ? "active" : "draft",
    description: "",
  });
  // Only the characteristics of the chosen category; values of others stay saved but hidden.
  const categoryFields = useMemo(
    () =>
      customFieldDefinitions.filter((field) => fieldAppliesToCategory(field, form.categoryId || null, categories)),
    [categories, customFieldDefinitions, form.categoryId],
  );
  // Variants may keep an axis the new category doesn't have: the server then says what to fix.
  const variantFields = useMemo(
    () => customFieldDefinitions.filter((field) => categoryFields.includes(field) || axisIds.has(field.id)),
    [axisIds, categoryFields, customFieldDefinitions],
  );
  const [visibility, setVisibility] = useState<VisibilityState>({
    showInApi: isEdit,
  });

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    setIsEditableProduct(!isEdit);

    const formDataResult = await getProductFormData();

    if (!formDataResult.ok) {
      setPageError(formDataResult.error);
      setIsLoading(false);
      return;
    }

    const {
      companyId: currentCompanyId,
      categories: nextCategories,
      customFields: nextCustomFields,
      canAddOptionValues: nextCanAddOptionValues,
      nextSku: nextSkuHint,
      variantSkuMode: nextVariantSkuMode,
    } = formDataResult.data;
    const defaultCustomValues = nextCustomFields.reduce<CustomFieldValuesState>((acc, field) => {
      if (field.field_type === "boolean") {
        acc[field.id] = false;
      }

      return acc;
    }, {});

    setCompanyId(currentCompanyId);
    setCategories(nextCategories);
    setCustomFieldDefinitions(nextCustomFields);
    setCustomFieldValues(defaultCustomValues);
    setCanAddOptionValues(nextCanAddOptionValues);
    setNextSku(nextSkuHint);
    setVariantSkuMode(nextVariantSkuMode);
    setVariants(emptyVariantsState());

    if (isEdit && productId) {
      const productResult = await getProductForEdit(productId);

      if (!productResult.ok) {
        setPageError(productResult.error);
      }

      const product = productResult.ok ? productResult.data.product : null;

      if (product) {
        setIsEditableProduct(true);

        // A product without variants has one variant without options: its barcode is the product's.
        const simpleVariant = productResult.ok
          ? productResult.data.variants.find((variant) => Object.keys(variant.options).length === 0)
          : undefined;
        setForm({
          name: product.name,
          sku: product.sku,
          barcode: simpleVariant?.barcode ?? "",
          categoryId: product.category_id ?? "",
          price: String(product.price),
          stock: String(product.stock),
          status: product.status,
          description: product.description ?? "",
        });
        setKeywords(product.keywords);
        setVisibility({
          showInApi: product.status === "hidden" || product.status === "draft" ? false : product.is_visible_in_api,
        });
      } else if (productResult.ok) {
        setIsEditableProduct(false);
        setPageError("Товар не найден в текущей компании.");
      }

      if (productResult.ok) {
        const nextValues = productResult.data.customValues.reduce<CustomFieldValuesState>((acc, row) => {
          const field = nextCustomFields.find((item) => item.id === row.custom_field_id);

          if (field) {
            acc[field.id] = getProductCustomValue(field, row);
          }

          return acc;
        }, { ...defaultCustomValues });

        setCustomFieldValues(nextValues);
        setMedia(productResult.data.media.map(mapProductMedia));
        setVariants(variantsStateFromProduct(productResult.data.variants, nextCustomFields));
      }
    }

    if (!isEdit && nextCategories[0]) {
      const category = nextCategories.find((item) => item.id === initialCategoryId) ?? nextCategories[0];
      setForm((current) => ({ ...current, categoryId: category.id }));
    }

    setIsLoading(false);
  }, [isEdit, productId, initialCategoryId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const previewUrls = previewUrlsRef.current;

    return () => {
      previewUrls.forEach((url) => URL.revokeObjectURL(url));
      previewUrls.clear();
    };
  }, []);

  function updateForm(field: keyof ProductFormState, value: string) {
    setForm((current) => ({ ...current, [field]: value }));

    if (field === "status") {
      const nextStatus = value as ProductStatus;

      setVisibility((current) => ({
        showInApi: nextStatus === "hidden" || nextStatus === "draft" ? false : current.showInApi,
      }));
    }
  }

  function updateCustomField(fieldId: string, value: CustomFieldValue) {
    setCustomFieldValues((current) => ({ ...current, [fieldId]: value }));
    setCustomFieldErrors((current) => ({ ...current, [fieldId]: "" }));
  }

  function updateVisibility(field: keyof VisibilityState | "hidden" | "draft", value: boolean) {
    if (field === "hidden") {
      setVisibility((current) => ({
        showInApi: value ? false : current.showInApi,
      }));
      setForm((current) => ({ ...current, status: value ? "hidden" : "active" }));
      return;
    }

    if (field === "draft") {
      setVisibility((current) => ({
        showInApi: value ? false : current.showInApi,
      }));
      setForm((current) => ({ ...current, status: value ? "draft" : "active" }));
      return;
    }

    if (form.status === "hidden" || form.status === "draft") {
      setVisibility((current) => ({ ...current, showInApi: false }));
      return;
    }

    setVisibility((current) => ({ ...current, showInApi: value }));
  }

  function addKeyword() {
    const nextKeyword = keywordInput.trim();

    if (!nextKeyword || keywords.includes(nextKeyword)) {
      return;
    }

    setKeywords((current) => [...current, nextKeyword]);
    setKeywordInput("");
  }

  function removeKeyword(keyword: string) {
    setKeywords((current) => current.filter((item) => item !== keyword));
  }

  function getMediaCount(type: MediaType) {
    return media.filter((item) => item.type === type).length;
  }

  async function uploadMediaFile(
    file: File,
    type: MediaType,
    productIdForMedia: string,
    sortOrder: number,
    skuForMedia?: string,
  ) {
    const fileLimitError = getFileLimitError(file, type);

    if (fileLimitError) {
      return { error: fileLimitError };
    }

    if (!companyId) {
      return { error: "Компания текущего пользователя не найдена." };
    }

    const accountResult = await getCurrentAccount();

    if (!accountResult.ok) {
      return { error: `Не удалось проверить сессию: ${accountResult.error}` };
    }

    if (!accountResult.data.user) {
      return { error: "Сессия пользователя не найдена. Войдите заново и повторите загрузку." };
    }

    if (isEdit && !isEditableProduct) {
      return { error: "Товар не найден в текущей компании." };
    }

    const storageFileName = createMediaStorageFileName(file, skuForMedia || form.sku || "product");
    const filePath = `${companyId}/${productIdForMedia}/${storageFileName}`;

    try {
      const upload = await storeMediaFile(filePath, file, {
        contentType: file.type || undefined,
        upsert: false,
      });

      if (upload.error !== null) {
        logMediaError({ stage: "storage_upload", file, path: filePath, error: upload.error });
        return { error: `Не удалось загрузить файл в локальное хранилище: ${upload.error}` };
      }

      const insertResult = await addProductMedia({
        productId: productIdForMedia,
        path: upload.path,
        mediaType: type,
        sortOrder,
      });

      if (!insertResult.ok) {
        logMediaError({ stage: "product_media_insert", file, path: filePath, error: insertResult.error });
        return { error: `Не удалось сохранить запись медиа: ${insertResult.error}` };
      }

      return { media: mapProductMedia(insertResult.data) };
    } catch (error) {
      logMediaError({ stage: "storage_upload", file, path: filePath, error });
      return { error: `Не удалось загрузить файл: ${getErrorMessage(error)}` };
    }
  }

  async function uploadPendingMedia(productIdForMedia: string, skuForMedia?: string) {
    const pendingMedia = media.filter((item) => item.source === "pending" && item.file);

    for (let index = 0; index < pendingMedia.length; index += 1) {
      const item = pendingMedia[index];

      if (!item.file) {
        continue;
      }

      setMedia((current) =>
        current.map((mediaItem) =>
          mediaItem.id === item.id ? { ...mediaItem, status: "processing", error: undefined } : mediaItem,
        ),
      );

      const result = await uploadMediaFile(item.file, item.type, productIdForMedia, index, skuForMedia);

      if (result.error) {
        setMedia((current) =>
          current.map((mediaItem) =>
            mediaItem.id === item.id ? { ...mediaItem, status: "failed", error: result.error } : mediaItem,
          ),
        );
        return result.error;
      }

      if (item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
        previewUrlsRef.current.delete(item.previewUrl);
      }

      if (result.media) {
        setMedia((current) => current.map((mediaItem) => (mediaItem.id === item.id ? result.media : mediaItem)));
      }
    }

    return null;
  }

  async function addFiles(files: FileList | null, type: MediaType) {
    if (!files?.length) {
      return;
    }

    setPageError(null);

    const selectedFiles = Array.from(files);
    const limit = type === "photo" ? MAX_PHOTOS : MAX_VIDEOS;
    const currentCount = getMediaCount(type);

    if (currentCount + selectedFiles.length > limit) {
      setPageError(type === "photo" ? "Можно загрузить не больше 10 фото." : "Можно загрузить не больше 3 видео.");
      return;
    }

    for (const file of selectedFiles) {
      const error = getFileLimitError(file, type);

      if (error) {
        setPageError(error);
        return;
      }
    }

    const nextMedia = selectedFiles.map((file) => {
      const previewUrl = type === "photo" ? URL.createObjectURL(file) : undefined;

      if (previewUrl) {
        previewUrlsRef.current.add(previewUrl);
      }

      return {
        id: `${file.name}-${file.lastModified}-${createId("media")}`,
        name: file.name,
        type,
        size: formatFileSize(file.size),
        status: "uploaded" as const,
        source: "pending" as const,
        file,
        previewUrl,
      };
    });

    setMedia((current) => [...nextMedia, ...current]);

    if (isEdit && productId) {
      for (let index = 0; index < nextMedia.length; index += 1) {
        const item = nextMedia[index];

        setMedia((current) =>
          current.map((mediaItem) =>
            mediaItem.id === item.id ? { ...mediaItem, status: "processing", error: undefined } : mediaItem,
          ),
        );

        const result = await uploadMediaFile(item.file, item.type, productId, currentCount + index, form.sku);

        if (result.error) {
          setPageError(result.error);
          setMedia((current) =>
            current.map((mediaItem) =>
              mediaItem.id === item.id ? { ...mediaItem, status: "failed", error: result.error } : mediaItem,
            ),
          );
          return;
        }

        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          previewUrlsRef.current.delete(item.previewUrl);
        }

        if (result.media) {
          setMedia((current) => current.map((mediaItem) => (mediaItem.id === item.id ? result.media : mediaItem)));
        }
      }
    }
  }

  async function removeMedia(id: string) {
    if (!companyId) {
      setPageError("Компания текущего пользователя не найдена.");
      return;
    }

    const itemToRemove = media.find((mediaItem) => mediaItem.id === id);

    if (!itemToRemove) {
      return;
    }

    if (itemToRemove.source === "existing") {
      setPageError(null);

      const result = await removeProductMedia(id);

      if (!result.ok) {
        setPageError(result.error);
        return;
      }
    }

    setMedia((current) => {
      const item = current.find((mediaItem) => mediaItem.id === id);

      if (item?.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
        previewUrlsRef.current.delete(item.previewUrl);
      }

      return current.filter((mediaItem) => mediaItem.id !== id);
    });
  }

  function validateCustomFields() {
    const nextErrors: Record<string, string> = {};

    categoryFields.forEach((field) => {
      if (axisIds.has(field.id)) return;
      const value = customFieldValues[field.id];
      const isEmpty = isEmptyCustomFieldValue(field, value);

      if (field.is_required && isEmpty) {
        nextErrors[field.id] = "Обязательное поле";
        return;
      }

      if (isEmpty) {
        return;
      }

      if (field.field_type === "number" && Number.isNaN(Number(value))) {
        nextErrors[field.id] = "Введите число";
      }

      if (field.field_type === "select") {
        const options = getFieldOptions(field);

        if (!options.includes(String(value))) {
          nextErrors[field.id] = "Выберите значение из списка";
        }
      }
    });

    setCustomFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function handleSave() {
    setPageError(null);
    setCustomFieldErrors({});

    if (!companyId) {
      setPageError("Компания текущего пользователя не найдена.");
      return;
    }

    if (!form.name.trim()) {
      setPageError("Название товара не должно быть пустым.");
      return;
    }

    if (!form.categoryId) {
      setPageError("Выберите категорию товара.");
      return;
    }

    if (isEdit && !isEditableProduct) {
      setPageError("Товар не найден в текущей компании.");
      return;
    }

    if (!categories.some((category) => category.id === form.categoryId && category.company_id === companyId)) {
      setPageError("Выбранная категория не найдена в текущей компании.");
      return;
    }

    // Empty: the server gives the company's next SKU.
    const skuForSave = form.sku.trim().toUpperCase();
    const barcodeError = variants.enabled ? null : barcodeProblem(cleanBarcode(form.barcode));
    if (barcodeError) {
      setPageError(barcodeError);
      return;
    }

    if (!validateCustomFields()) {
      setPageError("Проверьте пользовательские поля.");
      return;
    }

    const variantsError = variantsProblem(variants, variantFields);
    if (variantsError) {
      setPageError(variantsError);
      return;
    }

    setIsSaving(true);

    try {
    // One transaction on the server: SKU uniqueness, the product row, keywords, custom field values, variants.
    const productResult = await saveProduct({
      productId: isEdit ? (productId ?? null) : null,
      name: form.name,
      sku: skuForSave,
      categoryId: form.categoryId,
      price: form.price,
      stock: form.stock,
      // Variants carry their own barcodes.
      barcode: variants.enabled ? undefined : cleanBarcode(form.barcode),
      status: form.status,
      description: form.description,
      keywords,
      showInApi: visibility.showInApi,
      customValues: customFieldValues,
      variants: variantsPayload(variants),
    });

    if (!productResult.ok) {
      setPageError(productResult.error);
      setIsSaving(false);
      return;
    }

    const savedProductId = productResult.data.id;

    const mediaError = await uploadPendingMedia(savedProductId, productResult.data.sku);

    if (mediaError) {
      setPageError(mediaError);
      setIsSaving(false);
      return;
    }

    router.push("/dashboard/products");
    } catch (error) {
      logAppError("Product form save error", error);
      setPageError(getErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
      {/* min-w-0: wide tables (variants) scroll inside their card instead of pushing the side column out. */}
      <div className="min-w-0 space-y-6">
        {pageError ? (
          <Card className="border-red-100 bg-red-50">
            <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Фото и видео</CardTitle>
            <CardDescription>Файлы загружаются в локальное хранилище после сохранения товара.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <input
              ref={photoInputRef}
              className="hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic"
              multiple
              onChange={(event) => {
                void addFiles(event.target.files, "photo");
                event.target.value = "";
              }}
            />
            <input
              ref={videoInputRef}
              className="hidden"
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              multiple
              onChange={(event) => {
                void addFiles(event.target.files, "video");
                event.target.value = "";
              }}
            />

            <div className="rounded-lg border border-dashed border-blue-200 bg-blue-50/50 p-6 text-center">
              <div className="mx-auto flex size-12 items-center justify-center rounded-lg bg-white text-primary shadow-soft">
                <UploadCloud className="size-6" />
              </div>
              <h3 className="mt-4 text-sm font-semibold">Перетащите фото или видео сюда</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Фото до 20 MB, видео до 300 MB. До 10 фото и до 3 видео на товар.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button type="button" onClick={() => photoInputRef.current?.click()}>
                  <ImageIcon />
                  Загрузить фото
                </Button>
                <Button type="button" variant="outline" onClick={() => videoInputRef.current?.click()}>
                  <FileVideo />
                  Загрузить видео
                </Button>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {media.map((item) => {
                const StatusIcon = statusView[item.status].icon;

                return (
                  <div key={item.id} className="flex gap-3 rounded-lg border bg-white p-3">
                    <div className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-blue-50 text-blue-700">
                      {item.previewUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img alt={item.name} className="size-full object-cover" src={item.previewUrl} />
                      ) : item.type === "photo" ? (
                        <ImageIcon className="size-6" />
                      ) : (
                        <Play className="size-6" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{item.name}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {item.type} · {item.size}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Удалить медиа"
                          onClick={() => void removeMedia(item.id)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                      <Badge className={cn("mt-2 gap-1", statusView[item.status].className)}>
                        <StatusIcon className={cn("size-3", item.status === "processing" && "animate-spin")} />
                        {statusView[item.status].label}
                      </Badge>
                      {item.error ? <p className="mt-2 text-xs text-red-600">{item.error}</p> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Основная информация</CardTitle>
            <CardDescription>Название, артикул, штрих-код, категория, цена и описание.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2 md:col-span-2">
              <FieldLabel htmlFor="name">Название</FieldLabel>
              <Input
                id="name"
                value={form.name}
                placeholder="Например: Кольцо Classic"
                onChange={(event) => updateForm("name", event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="sku">Артикул</FieldLabel>
              <Input
                id="sku"
                className="font-mono"
                value={form.sku}
                placeholder={nextSku ? `Автоматически: ${nextSku}` : "Автоматически"}
                onChange={(event) => updateForm("sku", event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {variants.enabled
                  ? "Основа для артикулов вариантов."
                  : "Пусто — следующий номер по настройкам. Можно вписать свой."}
              </p>
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="barcode">Штрих-код</FieldLabel>
              {variants.enabled ? (
                <>
                  <Input id="barcode" value="" placeholder="У каждого варианта свой" disabled />
                  <p className="text-xs text-muted-foreground">Штрих-коды — в таблице вариантов ниже.</p>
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
            <div className="space-y-2">
              <FieldLabel htmlFor="category">Категория</FieldLabel>
              <select
                className={selectClass}
                disabled={isLoading || categories.length === 0}
                id="category"
                value={form.categoryId}
                onChange={(event) => updateForm("categoryId", event.target.value)}
              >
                <option value="">Выберите категорию</option>
                {categoryOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="price">Цена</FieldLabel>
              <Input
                id="price"
                value={form.price}
                placeholder="0"
                onChange={(event) => updateForm("price", event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="stock">Остаток</FieldLabel>
              {variants.enabled ? (
                <>
                  <Input id="stock" value={formatQuantity(variantsTotalStock(variants))} disabled />
                  <p className="text-xs text-muted-foreground">Сумма остатков вариантов.</p>
                </>
              ) : (
                <Input
                  id="stock"
                  inputMode="decimal"
                  value={form.stock}
                  placeholder="0"
                  onChange={(event) => updateForm("stock", event.target.value)}
                />
              )}
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="status">Статус</FieldLabel>
              <select
                className={selectClass}
                disabled={isLoading}
                id="status"
                value={form.status}
                onChange={(event) => updateForm("status", event.target.value as ProductStatus)}
              >
                <option value="active">Активен</option>
                <option value="hidden">Скрыт</option>
                <option value="out_of_stock">Нет в наличии</option>
                <option value="draft">Черновик</option>
              </select>
            </div>
            <div className="space-y-2 md:col-span-2">
              <FieldLabel htmlFor="description">Описание</FieldLabel>
              <Textarea
                id="description"
                value={form.description}
                placeholder="Краткое описание товара для каталога и API"
                onChange={(event) => updateForm("description", event.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        <ProductVariantsCard
          fields={variantFields}
          state={variants}
          onChange={setVariants}
          onTurnOff={(total) => setForm((current) => ({ ...current, stock: String(total) }))}
          baseSku={form.sku || nextSku}
          variantSkuMode={variantSkuMode}
          basePrice={form.price}
          simpleStock={form.stock}
          canAddValues={canAddOptionValues}
          disabled={isLoading || (isEdit && !isEditableProduct)}
        />

        <Card>
          <CardHeader>
            <CardTitle>Характеристики</CardTitle>
            <CardDescription>Характеристики выбранной категории. Настраиваются в разделе «Характеристики».</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {isLoading ? (
              <div className="md:col-span-2">
                <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  Загрузка пользовательских полей
                </span>
              </div>
            ) : null}
            {!isLoading && categoryFields.filter((field) => !axisIds.has(field.id)).length === 0 ? (
              <p className="text-sm text-muted-foreground md:col-span-2">
                {customFieldDefinitions.length === 0
                  ? "Характеристики пока не настроены."
                  : "У этой категории нет своих характеристик."}
              </p>
            ) : null}
            {!isLoading
              ? categoryFields.filter((field) => !axisIds.has(field.id)).map((field) => {
                  const inputId = getCustomFieldInputId(field);
                  const error = customFieldErrors[field.id];
                  const options = getFieldOptions(field);
                  const value = customFieldValues[field.id];
                  const shouldShowUnit = Boolean(field.unit) && ["number", "text"].includes(field.field_type);

                  return (
                    <div key={field.id} className="space-y-2">
                      <FieldLabel htmlFor={inputId}>
                        {field.name}
                        {field.is_required ? <span className="text-red-600"> *</span> : null}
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
                          className={selectClass}
                          disabled={isLoading}
                          value={String(value ?? "")}
                          onChange={(event) => updateCustomField(field.id, event.target.value)}
                        >
                          <option value="">Выберите значение</option>
                          {options.map((option) => (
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
                      {shouldShowUnit ? <p className="text-xs text-muted-foreground">Единица: {field.unit}</p> : null}
                      {error ? <p className="text-xs text-red-600">{error}</p> : null}
                    </div>
                  );
                })
              : null}
          </CardContent>
        </Card>
      </div>

      <aside className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Ключевые слова</CardTitle>
            <CardDescription>Используются для поиска и read-only API для ИИ.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex gap-2">
              <Input
                value={keywordInput}
                onChange={(event) => setKeywordInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addKeyword();
                  }
                }}
                placeholder="Добавить keyword"
              />
              <Button type="button" size="icon" onClick={addKeyword} aria-label="Добавить ключевое слово">
                <Plus />
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {keywords.map((keyword) => (
                <Badge key={keyword} className="gap-1 bg-blue-50 text-blue-700">
                  {keyword}
                  <button
                    className="rounded-sm text-blue-700 hover:text-blue-900"
                    type="button"
                    onClick={() => removeKeyword(keyword)}
                    aria-label={`Удалить ${keyword}`}
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Настройки отображения</CardTitle>
            <CardDescription>Контроль видимости товара в каталоге и API.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <ToggleRow
              title="Показывать в API"
              description={
                form.status === "hidden" || form.status === "draft"
                  ? "Доступно только для активных товаров и товаров без остатка."
                  : "Товар доступен внешнему AI-боту через read-only API."
              }
              checked={visibility.showInApi && form.status !== "hidden" && form.status !== "draft"}
              disabled={form.status === "hidden" || form.status === "draft"}
              onChange={(checked) => updateVisibility("showInApi", checked)}
            />
            <ToggleRow
              title="Скрыть товар"
              description="Скрытый товар не доступен в каталоге и API."
              checked={form.status === "hidden"}
              onChange={(checked) => updateVisibility("hidden", checked)}
            />
            <ToggleRow
              title="Черновик"
              description="Черновик не доступен в API до публикации."
              checked={form.status === "draft"}
              onChange={(checked) => updateVisibility("draft", checked)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-col gap-3 p-5">
            <Button type="button" onClick={() => void handleSave()} disabled={isSaving || isLoading}>
              {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
              Сохранить
            </Button>
            <Button asChild type="button" variant="outline">
              <Link href="/dashboard/products">Отмена</Link>
            </Button>
            {isEdit && productId && isEditableProduct ? (
              <Button asChild type="button" variant="ghost">
                <Link href={`/print/labels?products=${productId}`} target="_blank" rel="noopener">
                  <Printer />
                  Печать этикеток
                </Link>
              </Button>
            ) : null}
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
