import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { apiCallApi, type ApiCallRequest } from '@/services/api/apiCall';
import { apiClient } from '@/services/api/client';
import {
  DISPLAY_CURRENCY_STORAGE_KEY,
  FX_RATES_STORAGE_KEY,
  FX_RATES_TTL_MS,
  useFxRatesStore,
} from '@/stores/useFxRatesStore';
import {
  DISPLAY_CURRENCIES,
  convertCurrency,
  fetchLiveFxRates,
  parseFxRatesSnapshot,
  parseNbpAsk,
  parseRevolutQuote,
  type FxRatesSnapshot,
} from '@/utils/fxRates';

/** Shapes of the live responses of 2026-12-29. */
const revolut = (paid: number, currency = 'USD') => ({
  sender: { amount: paid, currency: 'PLN' },
  recipient: { amount: 10000, currency },
  rate: { from: 'PLN', to: currency, rate: 10000 / paid, timestamp: 1798533537406 },
  plans: [{ id: 'STANDARD', fees: { total: { amount: 0, currency: 'PLN' } } }],
});
const nbp = (ask: number) => ({
  table: 'C',
  code: 'USD',
  rates: [{ no: '251/C/NBP/2026', effectiveDate: '2026-12-29', bid: ask - 0.08, ask }],
});
const respond = (body: unknown, statusCode = 200) => ({
  statusCode,
  header: {},
  bodyText: JSON.stringify(body),
  body,
});
const mockApi = (answer: (url: string) => ReturnType<typeof respond> | Error) =>
  spyOn(apiCallApi, 'request').mockImplementation(async ({ url }: ApiCallRequest) => {
    const result = answer(url);
    if (result instanceof Error) throw result;
    return result;
  });
const isEur = (url: string) => /EUR|\/eur\//.test(url);
const healthy = (url: string) =>
  url.includes('revolut.com')
    ? respond(isEur(url) ? revolut(44584, 'EUR') : revolut(41721))
    : respond(nbp(isEur(url) ? 4.4889 : 4.1991));

const rates: FxRatesSnapshot = {
  plnPerUsd: 4,
  plnPerEur: 5,
  source: 'revolut',
  fetchedAt: 1,
};

afterEach(() => mock.restore());

describe('rate parsing', () => {
  test('Revolut: what is paid over what is received, else the inverse of its rate', () => {
    expect(parseRevolutQuote(revolut(41721))).toBeCloseTo(4.1721, 10);
    expect(parseRevolutQuote({ rate: { rate: 0.25 } })).toBe(4);
    expect(parseRevolutQuote({ ...revolut(41721), sender: {} })).toBeCloseTo(4.1721, 10);
  });

  test('NBP: the ask of the first row', () => {
    expect(parseNbpAsk(nbp(4.1991))).toBe(4.1991);
    expect(parseNbpAsk({ rates: [] })).toBeNull();
    expect(parseNbpAsk({ rates: [{ ask: '4.19' }] })).toBeNull();
  });

  test.each([0, -4, 0.5, 20, 1e9, NaN, Infinity])('a rate of %p is refused', (rate) => {
    expect(parseNbpAsk({ rates: [{ ask: rate }] })).toBeNull();
    expect(parseRevolutQuote({ rate: { rate: 1 / rate } })).toBeNull();
    expect(parseFxRatesSnapshot({ ...rates, plnPerEur: rate })).toBeNull();
  });

  test('an unexpected body has no rate', () => {
    for (const body of [
      null,
      'text',
      [],
      {},
      { sender: { amount: 1 }, recipient: { amount: 0 } },
    ]) {
      expect(parseRevolutQuote(body)).toBeNull();
      expect(parseNbpAsk(body)).toBeNull();
      expect(parseFxRatesSnapshot(body)).toBeNull();
    }
  });
});

describe('fetchLiveFxRates', () => {
  test('asks Revolut for both currencies, without a credential', async () => {
    const request = mockApi(healthy);
    expect(await fetchLiveFxRates()).toMatchObject({
      plnPerUsd: 4.1721,
      plnPerEur: 4.4584,
      source: 'revolut',
    });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [payload] of request.mock.calls) {
      expect(payload).toMatchObject({
        method: 'GET',
        header: { Accept: 'application/json' },
      });
      expect(payload.header?.['User-Agent']).toContain('Mozilla/');
      expect(payload.authIndex).toBeUndefined();
      expect(payload.url).toContain('fromCurrency=PLN&isRecipientAmount=true');
    }
  });

  test.each([
    ['an error status', () => respond({}, 429)],
    ['an unusable body', () => respond({ message: 'changed' })],
    ['a network error', () => new Error('offline')],
  ])('%s for one currency takes both rates from NBP', async (_, broken) => {
    mockApi((url) => (url.includes('revolut.com') && isEur(url) ? broken() : healthy(url)));
    expect(await fetchLiveFxRates()).toMatchObject({
      plnPerUsd: 4.1991,
      plnPerEur: 4.4889,
      source: 'nbp-c',
    });
  });

  test('rejects when neither source answers', async () => {
    mockApi(() => respond(null, 503));
    await expect(fetchLiveFxRates()).rejects.toThrow('nbp-c: HTTP 503');
  });
});

describe('convertCurrency', () => {
  test('converts every pair through PLN', () => {
    const table = DISPLAY_CURRENCIES.map((from) =>
      DISPLAY_CURRENCIES.map((to) => convertCurrency(100, from, to, rates).amount)
    );
    expect(table).toEqual([
      [100, 20, 25],
      [500, 100, 125],
      [400, 80, 100],
    ]);
  });

  test('reports the rate, rounds to cents and reads lower-case codes', () => {
    const live = { ...rates, plnPerUsd: 4.1721 };
    expect(convertCurrency(19.99, 'usd', 'PLN', live)).toEqual({
      amount: 83.4,
      currency: 'PLN',
      converted: true,
      rateUsed: 4.1721,
    });
  });

  test('the same currency needs no rates', () => {
    expect(convertCurrency(10, 'PLN', 'PLN', null)).toEqual({
      amount: 10,
      currency: 'PLN',
      converted: false,
      rateUsed: 1,
    });
  });

  test('without rates, or for a currency without one, the price stays as it is', () => {
    for (const [currency, known] of [
      ['USD', null],
      ['GBP', rates],
      [null, rates],
    ] as const) {
      expect(convertCurrency(10, currency, 'PLN', known)).toEqual({
        amount: 10,
        currency,
        converted: false,
        rateUsed: null,
      });
    }
  });
});

describe('FX rates store', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let storage: Map<string, string>;
  const store = () => useFxRatesStore.getState();

  beforeEach(() => {
    storage = new Map();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
      },
    });
    useFxRatesStore.setState({ displayCurrency: 'PLN', rates: null, loading: false, error: null });
  });
  afterAll(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  test('stores the chosen currency', () => {
    store().setDisplayCurrency('EUR');
    expect(store().displayCurrency).toBe('EUR');
    expect(storage.get(DISPLAY_CURRENCY_STORAGE_KEY)).toBe('EUR');
  });

  test('concurrent calls share one request and store its rates', async () => {
    const request = mockApi(healthy);
    const loading = Promise.all([store().ensureRates(), store().ensureRates({ force: true })]);
    expect(store().loading).toBe(true);
    await loading;
    expect(request).toHaveBeenCalledTimes(2); // USD and EUR
    expect(store()).toMatchObject({ loading: false, error: null, rates: { plnPerUsd: 4.1721 } });
    expect(JSON.parse(storage.get(FX_RATES_STORAGE_KEY)!)).toEqual(store().rates);
  });

  test('rates are kept for six hours unless a refresh is forced', async () => {
    const request = mockApi(healthy);
    const now = Date.now();
    expect(FX_RATES_TTL_MS).toBe(6 * 60 * 60 * 1000);
    const aged = (age: number) =>
      useFxRatesStore.setState({ rates: { ...rates, fetchedAt: now - age } });

    aged(FX_RATES_TTL_MS - 60_000);
    await store().ensureRates();
    expect(request).not.toHaveBeenCalled();
    await store().ensureRates({ force: true });
    expect(request).toHaveBeenCalledTimes(2);

    aged(FX_RATES_TTL_MS + 1);
    await store().ensureRates();
    expect(request).toHaveBeenCalledTimes(4);

    aged(-60_000); // stamped by a clock that ran ahead
    await store().ensureRates();
    expect(request).toHaveBeenCalledTimes(6);
  });

  test('a failed refresh keeps the previous rates and reports the error', async () => {
    mockApi(() => respond(null, 503));
    useFxRatesStore.setState({ rates });
    await store().ensureRates();
    expect(store()).toMatchObject({ rates, loading: false, error: 'nbp-c: HTTP 503' });

    mockApi(healthy);
    await store().ensureRates();
    expect(store()).toMatchObject({ error: null, rates: { plnPerUsd: 4.1721 } });
  });

  test('a response from an earlier connection is dropped; the new one asks for itself', async () => {
    let revision = 1;
    spyOn(apiClient, 'getConnectionRevision').mockImplementation(() => revision);
    const finish: Array<() => void> = [];
    let paid = 41721;
    spyOn(apiCallApi, 'request').mockImplementation(({ url }) => {
      const body = respond(isEur(url) ? revolut(44584, 'EUR') : revolut(paid));
      return new Promise((resolve) => finish.push(() => resolve(body)));
    });
    const first = store().ensureRates();
    revision = 2;
    paid = 40000;
    const second = store().ensureRates();
    expect(finish).toHaveLength(4);

    finish.slice(0, 2).forEach((done) => done());
    await first;
    expect(store()).toMatchObject({ rates: null, loading: true });
    expect(storage.has(FX_RATES_STORAGE_KEY)).toBe(false);

    finish.slice(2).forEach((done) => done());
    await second;
    expect(store()).toMatchObject({ rates: { plnPerUsd: 4 }, loading: false });
  });
});
