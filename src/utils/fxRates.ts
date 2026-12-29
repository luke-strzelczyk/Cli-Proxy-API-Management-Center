/**
 * What a card payment in USD or EUR costs in PLN, and prices converted with it.
 *
 * Revolut's buy quote is the exact cost for a Polish card. When it is unavailable, the National
 * Bank of Poland's table C sell rate stands in. Both go through the management API's plain request
 * proxy: no credential is attached.
 */

import { apiCallApi } from '@/services/api/apiCall';
import { isRecord } from '@/utils/helpers';
import { parseCurrencyCode } from '@/utils/subscriptionPrice';

export const DISPLAY_CURRENCIES = ['PLN', 'EUR', 'USD'] as const;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export type FxRatesSource = 'revolut' | 'nbp-c';

export interface FxRatesSnapshot {
  plnPerUsd: number;
  plnPerEur: number;
  source: FxRatesSource;
  fetchedAt: number;
}

export interface ConvertedAmount {
  amount: number;
  currency: string | null;
  converted: boolean;
  /** One unit of the original currency in the target currency; null when nothing is known. */
  rateUsed: number | null;
}

const REQUEST_HEADER = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
};
/** Outside this range it is a changed response format, not an exchange rate. */
const MIN_RATE = 0.5;
const MAX_RATE = 20;

export const isDisplayCurrency = (value: unknown): value is DisplayCurrency =>
  DISPLAY_CURRENCIES.some((currency) => currency === value);

const validRate = (value: unknown): number | null =>
  typeof value === 'number' && value > MIN_RATE && value < MAX_RATE ? value : null;

const amountOf = (value: unknown): number =>
  isRecord(value) && typeof value.amount === 'number' ? value.amount : NaN;

/** PLN paid per unit bought, from a Revolut quote for a fixed amount of that currency. */
export function parseRevolutQuote(body: unknown): number | null {
  if (!isRecord(body)) return null;
  const paid = validRate(amountOf(body.sender) / amountOf(body.recipient));
  if (paid !== null) return paid;
  return isRecord(body.rate) && typeof body.rate.rate === 'number'
    ? validRate(1 / body.rate.rate)
    : null;
}

/** The sell ("ask") rate of an NBP table C response. */
export function parseNbpAsk(body: unknown): number | null {
  const rate: unknown = isRecord(body) && Array.isArray(body.rates) ? body.rates[0] : null;
  return isRecord(rate) ? validRate(rate.ask) : null;
}

/** Read a stored snapshot; anything incomplete or out of range is not one. */
export function parseFxRatesSnapshot(raw: unknown): FxRatesSnapshot | null {
  if (!isRecord(raw)) return null;
  const { source, fetchedAt } = raw;
  const plnPerUsd = validRate(raw.plnPerUsd);
  const plnPerEur = validRate(raw.plnPerEur);
  return plnPerUsd !== null &&
    plnPerEur !== null &&
    (source === 'revolut' || source === 'nbp-c') &&
    typeof fetchedAt === 'number' &&
    Number.isFinite(fetchedAt)
    ? { plnPerUsd, plnPerEur, source, fetchedAt }
    : null;
}

const SOURCES: ReadonlyArray<{
  source: FxRatesSource;
  url: (currency: 'USD' | 'EUR') => string;
  parse: (body: unknown) => number | null;
}> = [
  {
    source: 'revolut',
    url: (currency) =>
      `https://www.revolut.com/api/exchange/quote?amount=10000&country=PL&fromCurrency=PLN&isRecipientAmount=true&toCurrency=${currency}`,
    parse: parseRevolutQuote,
  },
  {
    source: 'nbp-c',
    url: (currency) =>
      `https://api.nbp.pl/api/exchangerates/rates/c/${currency.toLowerCase()}/?format=json`,
    parse: parseNbpAsk,
  },
];

/** Both rates always come from the same source. Rejects when neither source answers in full. */
export async function fetchLiveFxRates(): Promise<FxRatesSnapshot> {
  let failure: unknown = null;
  for (const { source, url, parse } of SOURCES) {
    const read = async (currency: 'USD' | 'EUR'): Promise<number> => {
      const result = await apiCallApi.request({
        method: 'GET',
        url: url(currency),
        header: REQUEST_HEADER,
      });
      if (result.statusCode < 200 || result.statusCode > 299) {
        throw new Error(`${source}: HTTP ${result.statusCode}`);
      }
      const rate = parse(result.body);
      if (rate === null) throw new Error(`${source}: no usable ${currency} rate`);
      return rate;
    };
    try {
      const [plnPerUsd, plnPerEur] = await Promise.all([read('USD'), read('EUR')]);
      return { plnPerUsd, plnPerEur, source, fetchedAt: Date.now() };
    } catch (error: unknown) {
      failure = error;
    }
  }
  throw failure;
}

/** Convert through PLN, to whole cents. A price that cannot be converted keeps its currency. */
export function convertCurrency(
  amount: number,
  fromCurrency: string | null | undefined,
  toCurrency: DisplayCurrency,
  rates: FxRatesSnapshot | null | undefined
): ConvertedAmount {
  const from = parseCurrencyCode(fromCurrency);
  if (from === toCurrency) return { amount, currency: toCurrency, converted: false, rateUsed: 1 };
  if (!rates || !isDisplayCurrency(from)) {
    return { amount, currency: from, converted: false, rateUsed: null };
  }
  const pln = { PLN: 1, USD: rates.plnPerUsd, EUR: rates.plnPerEur };
  const rateUsed = pln[from] / pln[toCurrency];
  return {
    amount: Math.round(amount * rateUsed * 100) / 100,
    currency: toCurrency,
    converted: true,
    rateUsed,
  };
}
