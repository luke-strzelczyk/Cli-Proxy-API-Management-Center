import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import {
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
