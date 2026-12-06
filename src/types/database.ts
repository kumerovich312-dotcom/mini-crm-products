import type { Role } from "@/server/permissions";

export type ProductStatus = "active" | "hidden" | "out_of_stock" | "draft";
export type MediaType = "photo" | "video";
export type MediaStatus = "uploaded" | "processing" | "ready" | "failed";
export type CustomFieldType = "text" | "number" | "select" | "boolean";

export interface Company {
  id: string;
  name: string;
  slug: string;
  sku_prefix: string;
  /** SKU = <prefix>-<counter padded to this many digits>, e.g. ABC-00124. */
  sku_number_digits: number;
  /** The number the next product without a SKU gets (catalog_next_sku()). */
  sku_next_number: number;
  /** Variant SKUs end with the values (ABC-00124-38) or with a number (ABC-00124-1). */
  variant_sku_mode: "values" | "number";
  /** Counter of the shop's own EAN-13 barcodes: 20 + 10 digits + check digit. */
  barcode_next_number: number;
  company_code: string | null;
  currency: string;
  /** Relative media path of the company logo (<company_id>/branding/<file>), or null. */
  logo_path: string | null;
  created_at: string;
  updated_at: string;
}

export interface Profile {
  id: string;
  user_id: string;
  company_id: string;
  email: string | null;
  full_name: string | null;
  role: Role;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  company_id: string;
  /** Up to three levels; null for a top-level category. */
  parent_id: string | null;
  name: string;
  code: string;
  /** Latin page address for the website, unique within the company. */
  slug: string;
  description: string | null;
  image_path: string | null;
  seo_title: string | null;
  seo_description: string | null;
  sort_order: number;
  is_active: boolean;
  /** "Как ещё ищут": words that find every product of the category and its subcategories. */
  search_words: string[];
  created_at: string;
  updated_at: string;
}

export type ProductKind = "goods" | "service";

export interface Product {
  id: string;
  company_id: string;
  category_id: string | null;
  name: string;
  sku: string;
  price: number;
  stock: number;
  status: ProductStatus;
  /** A service is sold like goods but has no stock, variants or barcode of its own. */
  kind: ProductKind;
  /** Services only: the cashier types the price at each sale. */
  price_at_sale: boolean;
  /** Services may be left out of the seller's percent; goods always count. */
  in_sales_percent: boolean;
  /** For the list and the bot, up to 300 characters. */
  short_description: string | null;
  /** Full description in the short markup of modules/catalog/rich-text.ts. */
  description: string | null;
  /** Crossed-out price; shown only while above the price. */
  compare_at_price: number | null;
  /** Page address on the site, unique in the company. */
  slug: string;
  seo_title: string | null;
  seo_description: string | null;
  keywords: string[];
  /** "Для бота": the bot and the read-only API see the product. */
  is_visible_in_api: boolean;
  /** "На сайте". */
  show_on_site: boolean;
  /** «✦ ИИ · проверить»: texts written by the AI that nobody has checked yet. */
  ai_unchecked_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Characteristic id (custom_fields.id) → value, e.g. { "<size id>": "38" }. Empty for a simple product. */
export type VariantOptions = Record<string, string>;

export interface ProductVariant {
  id: string;
  company_id: string;
  product_id: string;
  sku: string;
  options: VariantOptions;
  /** null: the product's price. */
  price: number | null;
  stock: number;
  is_active: boolean;
  sort_order: number;
  /** EAN-13 / EAN-8 / UPC-A, unique in the company; the shop's own 20… code unless typed in. */
  barcode: string;
  created_at: string;
  updated_at: string;
}

export interface ProductMedia {
  id: string;
  company_id: string;
  product_id: string;
  media_type: MediaType;
  original_url: string;
  processed_url: string | null;
  thumbnail_url: string | null;
  file_name: string | null;
  file_size_bytes: number | null;
  status: MediaStatus;
  /** The first photo is the main one. */
  sort_order: number;
  /** The photo shows one value of a variant characteristic, e.g. colour "чёрный"; null for all. */
  option_field_id: string | null;
  option_value: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomField {
  id: string;
  company_id: string;
  name: string;
  key: string;
  field_type: CustomFieldType;
  unit: string | null;
  options: unknown;
  is_required: boolean;
  is_visible_in_api: boolean;
  sort_order: number;
  /** Categories the characteristic applies to (with their subcategories); empty: every category. */
  category_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface ProductCustomValue {
  id: string;
  company_id: string;
  product_id: string;
  custom_field_id: string;
  value_text: string | null;
  value_number: number | null;
  value_boolean: boolean | null;
  value_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface Database {
  public: {
    Tables: {
      companies: {
        Row: Company;
        Insert: Omit<Company, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<Company, "id">>;
        Relationships: [];
      };
      profiles: {
        Row: Profile;
        Insert: Omit<Profile, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<Profile, "id" | "user_id" | "company_id" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      categories: {
        Row: Category;
        Insert: Omit<Category, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<Category, "id" | "company_id" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      products: {
        Row: Product;
        Insert: Omit<Product, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<Product, "id" | "company_id" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      product_media: {
        Row: ProductMedia;
        Insert: Omit<ProductMedia, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<ProductMedia, "id" | "company_id" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      custom_fields: {
        Row: Omit<CustomField, "category_ids">;
        Insert: Omit<CustomField, "id" | "category_ids" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<CustomField, "id" | "company_id" | "category_ids" | "created_at" | "updated_at">>;
        Relationships: [];
      };
      product_custom_values: {
        Row: ProductCustomValue;
        Insert: Omit<ProductCustomValue, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Omit<ProductCustomValue, "id" | "company_id" | "product_id" | "custom_field_id" | "created_at" | "updated_at">>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
}
