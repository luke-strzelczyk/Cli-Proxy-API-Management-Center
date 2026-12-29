import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import {
  DETECTED_PLAN_STORAGE_KEY,
  PLAN_PRICES_STORAGE_KEY,
  SUBSCRIPTION_META_STORAGE_KEY,
  useSubscriptionBillingStore,
} from '@/stores/useSubscriptionBillingStore';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const NAME = 'claude-jan.kowalski@example.com.json';
const text = (price: number) =>
  JSON.stringify({
    email: 'jan.kowalski@example.com',
    access_token: 'secret-access',
    refresh_token: 'secret-refresh',
    lgb_subscription: { paid_until: '2027-01-15', price, currency: 'EUR' },
  });

let storage: Map<string, string>;
let events: string[];
const store = () => useSubscriptionBillingStore.getState();
const price = (name = NAME) => store().entries[name]?.meta?.price;

beforeEach(() => {
  storage = new Map();
  events = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      dispatchEvent: (event: Event) => events.push(event.type),
    },
  });
  store().clear();
});
afterEach(() => mock.restore());
afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

describe('subscription billing store', () => {
  test('downloads once per file version and shares a download in flight', async () => {
    const download = spyOn(authFilesApi, 'downloadText').mockResolvedValue(text(200));
    const file = { name: NAME, modified: 100 };
    await Promise.all([store().hydrateForFiles([file]), store().hydrateForFiles([file])]);
    await store().hydrateForFiles([file]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(price()).toBe(200);

    download.mockResolvedValue(text(250));
    await store().hydrateForFiles([{ ...file, modified: 200 }]);
    expect(download).toHaveBeenCalledTimes(2);
    expect(price()).toBe(250);
  });

  test('keeps no token, address or file name, in memory or in the browser', async () => {
    spyOn(authFilesApi, 'downloadText').mockResolvedValue(text(200));
    await store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    const saved = storage.get(SUBSCRIPTION_META_STORAGE_KEY) ?? '';
    expect(saved).toContain('2027-01-15');
    expect(saved).not.toMatch(/secret|example|kowalski|token/);
    expect(JSON.stringify(store().entries[NAME])).not.toMatch(/secret|example|token/);
  });

  test('a new session reads the browser copy instead of downloading', async () => {
    const download = spyOn(authFilesApi, 'downloadText').mockResolvedValue(text(200));
    await store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    store().clear();
    expect(store().entries).toEqual({});
    await store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(price()).toBe(200);

    store().clear({ forget: true });
    expect(storage.has(SUBSCRIPTION_META_STORAGE_KEY)).toBe(false);
  });

  test('skips runtime-only credentials and reads a value already in the list', async () => {
    const download = spyOn(authFilesApi, 'downloadText');
    await store().hydrateForFiles([
      { name: 'runtime', runtimeOnly: true },
      { name: 'listed.json', modified: 1, lgb_subscription: { price: 20 } },
    ]);
    expect(download).not.toHaveBeenCalled();
    expect(price('listed.json')).toBe(20);
    expect(store().entries.runtime).toBeUndefined();
  });

  test('a failed download is silent and tried again next time', async () => {
    const consoleError = spyOn(console, 'error');
    const download = spyOn(authFilesApi, 'downloadText').mockRejectedValueOnce(
      new Error('offline')
    );
    await store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    expect(store().entries[NAME]).toBeUndefined();
    expect(consoleError).not.toHaveBeenCalled();
    download.mockResolvedValue(text(200));
    await store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    expect(price()).toBe(200);
  });

  test('saves the payload, updates at once and announces the change', async () => {
    const patch = spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const file = { name: NAME, modified: 100 };
    await store().saveForFile(file, { price: 400, currency: 'PLN', autoRenew: false });
    expect(patch).toHaveBeenCalledWith(NAME, {
      lgb_subscription: { price: 400, currency: 'PLN', auto_renew: false },
    });
    expect(price()).toBe(400);
    expect(events).toEqual(['auth-files-changed']);

    await store().saveForFile(file, null);
    expect(patch).toHaveBeenLastCalledWith(NAME, { lgb_subscription: null });
    expect(store().entries[NAME]).toMatchObject({ meta: null, loaded: true });
  });

  test('a download that started before a save cannot undo it', async () => {
    let finish = (_: string) => {};
    spyOn(authFilesApi, 'downloadText').mockReturnValue(new Promise((done) => (finish = done)));
    spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const file = { name: NAME, modified: 100 };
    const hydrating = store().hydrateForFiles([file]);
    await store().saveForFile(file, { price: 400 });
    finish(text(200));
    await hydrating;
    expect(price()).toBe(400);
  });

  test('a failed save changes nothing and reaches the caller', async () => {
    spyOn(authFilesApi, 'patchFields').mockRejectedValue(new Error('nope'));
    await expect(store().saveForFile({ name: NAME }, { price: 1 })).rejects.toThrow('nope');
    expect(store().entries).toEqual({});
    expect(events).toEqual([]);
  });

  test('a response from an earlier connection is dropped', async () => {
    let revision = 1;
    spyOn(apiClient, 'getConnectionRevision').mockImplementation(() => revision);
    store().clear();
    let finish = (_: string) => {};
    spyOn(authFilesApi, 'downloadText').mockReturnValue(new Promise((done) => (finish = done)));
    const hydrating = store().hydrateForFiles([{ name: NAME, modified: 100 }]);
    revision = 2;
    finish(text(200));
    await hydrating;
    expect(store().entries).toEqual({});
    expect(storage.size).toBe(0);
  });
});

describe('plan prices in the billing store', () => {
  const entry = (value: number) => ({
    price: value,
    currency: 'PLN',
    billingPeriod: 'monthly' as const,
  });
  const stored = (updatedAt: number, value: number) => ({
    updated_at: updatedAt,
    plans: { pro: { price: value, currency: 'PLN', billing_period: 'monthly' } },
  });
  const codexText = (updatedAt: number, value: number) =>
    JSON.stringify({
      access_token: 'secret-access',
      lgb_subscription: { price: 5 },
      lgb_plan_prices: stored(updatedAt, value),
    });
  const codex = (name: string, modified = 100) => ({ name, type: 'codex', modified });
  const proPrice = () => store().planPrices.codex?.plans.pro?.price;
  const FAR_FUTURE = 9_000_000_000_000;

  test('one download brings the details and the newest plan prices of all files', async () => {
    const texts: Record<string, string> = {
      'a.json': codexText(2, 800),
      'b.json': codexText(1, 700),
    };
    const download = spyOn(authFilesApi, 'downloadText').mockImplementation((name) =>
      Promise.resolve(texts[name])
    );
    const files = [codex('a.json'), codex('b.json')];
    await store().hydrateForFiles(files);
    expect(download).toHaveBeenCalledTimes(2);
    expect(price('b.json')).toBe(5);
    expect(proPrice()).toBe(800);
    expect(JSON.parse(storage.get(PLAN_PRICES_STORAGE_KEY)!)).toEqual({ codex: stored(2, 800) });

    // A reload reads the browser copy, even if only the per-file cache is left.
    store().clear();
    expect(store().planPrices).toEqual({});
    storage.delete(PLAN_PRICES_STORAGE_KEY);
    await store().hydrateForFiles(files);
    expect(download).toHaveBeenCalledTimes(2);
    expect(proPrice()).toBe(800);

    // Another device changed the price of one file.
    texts['b.json'] = codexText(3, 900);
    await store().hydrateForFiles([codex('a.json'), codex('b.json', 200)]);
    expect(download).toHaveBeenCalledTimes(3);
    expect(proPrice()).toBe(900);
  });

  test('reads prices already in the list without a download', async () => {
    const download = spyOn(authFilesApi, 'downloadText');
    await store().hydrateForFiles([{ ...codex('a.json'), lgb_plan_prices: stored(1, 800) }]);
    expect(download).not.toHaveBeenCalled();
    expect(proPrice()).toBe(800);
  });

  test('saves only the changed provider, to each of its files, once', async () => {
    const patch = spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const files = [
      codex('a.json'),
      codex('b.json'),
      codex('b.json'),
      { ...codex('runtime'), runtimeOnly: true },
      { name: NAME, type: 'claude', modified: 100 },
    ];
    const before = Date.now();
    const next = { codex: { updatedAt: 0, plans: { pro: entry(800) } } };
    await store().savePlanPrices({ ...next, claude: { updatedAt: 0, plans: {} } }, files);
    expect(patch.mock.calls.map(([name]) => name)).toEqual(['a.json', 'b.json']);
    const { updatedAt } = store().planPrices.codex!;
    expect(updatedAt).toBeGreaterThanOrEqual(before);
    expect(patch).toHaveBeenLastCalledWith('b.json', { lgb_plan_prices: stored(updatedAt, 800) });
    expect(events).toEqual(['auth-files-changed']);

    await store().savePlanPrices(next, files);
    expect(patch).toHaveBeenCalledTimes(2);
  });

  test('clearing every price writes a dated tombstone', async () => {
    spyOn(authFilesApi, 'downloadText').mockResolvedValue(codexText(1, 800));
    const patch = spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    await store().hydrateForFiles([codex('a.json')]);
    await store().savePlanPrices({ codex: { updatedAt: 1, plans: {} } }, [codex('a.json')]);
    const { updatedAt } = store().planPrices.codex!;
    expect(updatedAt).toBeGreaterThan(1);
    expect(patch).toHaveBeenCalledWith('a.json', {
      lgb_plan_prices: { updated_at: updatedAt, plans: {} },
    });
    expect(proPrice()).toBeUndefined();
    expect(price('a.json')).toBe(5);

    store().clear();
    await store().hydrateForFiles([codex('a.json')]);
    expect(proPrice()).toBeUndefined();
  });

  test('a provider without credentials keeps its prices in the browser', async () => {
    const patch = spyOn(authFilesApi, 'patchFields');
    await store().savePlanPrices({ codex: { updatedAt: 0, plans: { pro: entry(800) } } }, []);
    expect(patch).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    store().clear();
    await store().hydrateForFiles([]);
    expect(proPrice()).toBe(800);

    store().clear({ forget: true });
    await store().hydrateForFiles([]);
    expect(store().planPrices).toEqual({});
    expect(storage.has(PLAN_PRICES_STORAGE_KEY)).toBe(false);
  });

  test('a download that started before a save brings its details but not its old price', async () => {
    let finish = (_: string) => {};
    spyOn(authFilesApi, 'downloadText').mockReturnValue(new Promise((done) => (finish = done)));
    spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const hydrating = store().hydrateForFiles([codex('a.json')]);
    const next = { codex: { updatedAt: 0, plans: { pro: entry(800) } } };
    await store().savePlanPrices(next, [codex('a.json')]);
    finish(codexText(1, 700));
    await hydrating;
    expect(proPrice()).toBe(800);
    expect(price('a.json')).toBe(5);
  });

  test('an edit wins over a copy stamped by a clock that runs ahead', async () => {
    spyOn(authFilesApi, 'downloadText').mockResolvedValue(codexText(FAR_FUTURE, 700));
    spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    await store().hydrateForFiles([codex('a.json')]);
    const next = { codex: { updatedAt: FAR_FUTURE, plans: { pro: entry(800) } } };
    await store().savePlanPrices(next, [codex('a.json')]);
    expect(store().planPrices.codex?.updatedAt).toBe(FAR_FUTURE + 1);
  });

  test('a failed save changes nothing; one written copy is enough for a new price', async () => {
    const patch = spyOn(authFilesApi, 'patchFields').mockRejectedValue(new Error('nope'));
    const files = [codex('a.json'), codex('b.json')];
    const next = { codex: { updatedAt: 0, plans: { pro: entry(800) } } };
    await expect(store().savePlanPrices(next, files)).rejects.toThrow('nope');
    expect(store().planPrices).toEqual({});
    expect(events).toEqual([]);

    patch.mockRejectedValueOnce(new Error('nope')).mockResolvedValue(undefined);
    await store().savePlanPrices(next, files);
    expect(proPrice()).toBe(800);
  });

  test('a clear outranks the old price in a file that could not be written', async () => {
    const patch = spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const files = [codex('a.json'), codex('b.json')];
    const cleared = { codex: { updatedAt: 0, plans: {} } };
    await store().savePlanPrices({ codex: { updatedAt: 0, plans: { pro: entry(1) } } }, files);
    const old = store().planPrices.codex!.updatedAt;
    patch.mockRejectedValueOnce(new Error('nope'));
    await store().savePlanPrices(cleared, files);
    expect(patch).toHaveBeenCalledTimes(4);
    const tombstone = patch.mock.lastCall![1].lgb_plan_prices;

    // Another browser finds the tombstone in one file and the old price in the other.
    store().clear({ forget: true });
    const texts: Record<string, string> = {
      'a.json': codexText(old, 1),
      'b.json': JSON.stringify({ lgb_plan_prices: tombstone }),
    };
    spyOn(authFilesApi, 'downloadText').mockImplementation(async (name) => texts[name]);
    await store().hydrateForFiles(files);
    expect(store().planPrices.codex?.plans).toEqual({});

    // Also after a reload, from the browser copy alone.
    store().clear();
    await store().hydrateForFiles([]);
    expect(store().planPrices.codex?.plans).toEqual({});
  });

  test('a clear that reaches no file keeps the prices and is reported', async () => {
    const patch = spyOn(authFilesApi, 'patchFields').mockResolvedValue(undefined);
    const files = [codex('a.json'), codex('b.json')];
    await store().savePlanPrices({ codex: { updatedAt: 0, plans: { pro: entry(1) } } }, files);
    patch.mockRejectedValue(new Error('nope'));
    const cleared = { codex: { updatedAt: 0, plans: {} } };
    await expect(store().savePlanPrices(cleared, files)).rejects.toThrow('nope');
    expect(proPrice()).toBe(1);
  });

  test('stops writing when the connection changes', async () => {
    let revision = 1;
    spyOn(apiClient, 'getConnectionRevision').mockImplementation(() => revision);
    store().clear();
    const patch = spyOn(authFilesApi, 'patchFields').mockImplementation(async () => {
      revision = 2;
    });
    const next = { codex: { updatedAt: 0, plans: { pro: entry(800) } } };
    await store().savePlanPrices(next, [codex('a.json'), codex('b.json')]);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(store().planPrices).toEqual({});
    expect(storage.size).toBe(0);
  });

  test('remembers the last plan under a hash and forgets it with its file', async () => {
    spyOn(authFilesApi, 'downloadText').mockResolvedValue('{}');
    const file = { name: NAME, type: 'antigravity', modified: 100 };
    store().rememberDetectedPlan(NAME, 'ultra');
    const saved = storage.get(DETECTED_PLAN_STORAGE_KEY)!;
    expect(saved).toContain('ultra');
    expect(saved).not.toMatch(/example|kowalski|claude/);

    store().clear();
    expect(store().lastSeenPlanByName).toEqual({});
    await store().hydrateForFiles([file]);
    expect(store().lastSeenPlanByName).toEqual({ [NAME]: 'ultra' });

    await store().hydrateForFiles([{ ...file, name: 'other.json' }]);
    expect(storage.get(DETECTED_PLAN_STORAGE_KEY)).toBe('{}');

    store().rememberDetectedPlan(NAME, 'pro');
    store().rememberDetectedPlan(NAME, null);
    expect(store().lastSeenPlanByName).toEqual({});
    expect(storage.get(DETECTED_PLAN_STORAGE_KEY)).toBe('{}');
  });
});
