// SKU format of the company, shared by the server, the product card and the settings page.
// The database builds the same string in catalog_next_sku() (migration 0006).

export const SKU_PREFIX_PATTERN = /^[A-Z0-9]{2,6}$/;
export const MIN_SKU_DIGITS = 3;
export const MAX_SKU_DIGITS = 8;
export const MAX_SKU_NUMBER = 999_999_999_999;

/** ABC + 5 digits + 124 → "ABC-00124"; a number longer than the digits is written in full. */
export function formatSku(prefix: string, digits: number, number: number): string {
  const text = String(Math.trunc(number));
  return `${prefix.toUpperCase()}-${text.length >= digits ? text : text.padStart(digits, "0")}`;
}
