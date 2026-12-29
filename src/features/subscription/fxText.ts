import type { TFunction } from 'i18next';
import type { FxRatesSnapshot, FxRatesSource } from '@/utils/fxRates';
import type { SubscriptionDisplayPrice } from '@/utils/subscriptionBilling';

const SOURCE_NAMES: Record<FxRatesSource, string> = { revolut: 'Revolut', 'nbp-c': 'NBP C' };

/** Rates below 1 (PLN to USD) need more digits to say anything. */
const formatRate = (rate: number, locale?: string): string =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: rate < 1 ? 4 : 2,
  }).format(rate);

/** `Revolut: 1 USD = 4.18 PLN · 1 EUR = 4.46 PLN` */
export const describeFxRates = (t: TFunction, rates: FxRatesSnapshot, locale?: string): string =>
  t('subscription_billing.fx_rates', {
    source: SOURCE_NAMES[rates.source],
    usd: formatRate(rates.plnPerUsd, locale),
    eur: formatRate(rates.plnPerEur, locale),
  });

/** `Original: $200/mo · Revolut 4.18`; null for a price shown in its own currency. */
export const describeOriginalPrice = (
  t: TFunction,
  price: SubscriptionDisplayPrice | null,
  rates: FxRatesSnapshot | null | undefined,
  locale?: string
): string | null =>
  price?.original && rates
    ? t('subscription_billing.price_original_rate', {
        price: price.original.label,
        source: SOURCE_NAMES[rates.source],
        rate: formatRate(price.original.rate, locale),
      })
    : null;
