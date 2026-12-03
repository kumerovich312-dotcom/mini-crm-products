// Phone numbers as they are stored and used as a login: "+" and 8–15 digits, e.g. +996555123456.
// Numbers typed without a country code are taken as Kyrgyz (+996). Pure: safe in client components.

const COUNTRY = "996";

/** "+996 555 12-34-56", "0555 123 456", "555123456" → "+996555123456"; null when it is not a phone. */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || /[^\d\s()+\-.]/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) {
    // +996…, +7…: already with the country code.
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.length === 10 && digits.startsWith("0")) {
    digits = COUNTRY + digits.slice(1);
  } else if (digits.length === 9) {
    digits = COUNTRY + digits;
  }
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

/** "+996555123456" → "+996 555 123 456"; other countries as stored. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const match = /^\+996(\d{3})(\d{3})(\d{3})$/.exec(phone);
  return match ? `+996 ${match[1]} ${match[2]} ${match[3]}` : phone;
}

/** Digits for wa.me links: "+996555123456" → "996555123456". */
export function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}
