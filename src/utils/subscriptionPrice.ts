/** The parts of a price, shared by per-account billing and per-plan prices. */

export type SubscriptionBillingPeriod = 'monthly' | 'yearly';

/** The currencies offered for a price. A stored price may still use any other ISO code. */
export const SUBSCRIPTION_CURRENCIES = ['PLN', 'EUR', 'USD'] as const;

export const parseBillingPeriod = (value: unknown): SubscriptionBillingPeriod | null =>
  value === 'monthly' || value === 'yearly' ? value : null;

/** Three-letter ISO 4217 code, upper-cased. */
export const parseCurrencyCode = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
};

export const parsePrice = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

/** Form text to a price in whole cents: blank or 0 is "no price" (0), null is not a price. */
export const parsePriceInput = (text: string): number | null => {
  const price = text.trim() ? Number(text) : 0;
  return Number.isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : null;
};
