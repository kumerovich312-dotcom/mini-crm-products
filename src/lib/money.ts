// Prices as the shop shows them: "1 290 сом", "15 000 ₸". Shared by labels and the product card.

const CURRENCY_LABELS: Record<string, string> = { KGS: "сом", KZT: "₸", RUB: "₽", USD: "$", EUR: "€", UZS: "сум" };
const moneyFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

/** "сом" for KGS; an unknown code is shown as is. */
export function currencyLabel(currency: string) {
  return CURRENCY_LABELS[currency] ?? currency;
}

/** "1 290" without the currency. */
export function formatAmount(value: number) {
  return moneyFormat.format(value);
}

/** "1 290 сом". */
export function formatMoney(value: number, currency: string) {
  return `${moneyFormat.format(value)} ${currencyLabel(currency)}`;
}
