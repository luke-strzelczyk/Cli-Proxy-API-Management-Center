/**
 * Typed subscription details (paid-until date, price, renewal) of each credential.
 *
 * They live in the auth file itself as `lgb_subscription`. The credentials list does not return
 * that field, so it is read from the downloaded file: everything else in the download, tokens
 * included, is dropped at once. The result is cached against the file's modification time, so an
 * unchanged file is downloaded once per browser. The browser copy holds only the parsed details
 * under a hash of the file name, because file names contain e-mail addresses.
 *
 * The same download carries `lgb_plan_prices`, the default prices of the provider's plans. All
 * files of a provider hold one shared value, so it is kept once per provider, newest edit first.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { create } from 'zustand';
import { notifyAuthFilesChanged } from '@/features/authFiles/authFilesEvents';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import { isRecord } from '@/utils/helpers';
import {
  parseAuthFileSubscriptionMeta,
  serializeAuthFileSubscriptionMeta,
  type AuthFileSubscriptionMeta,
} from '@/utils/subscriptionBilling';
import {
  PLAN_PRICE_PROVIDERS,
  mergeProviderPlanPrices,
  parseProviderPlanPrices,
  planPriceProviderOf,
  samePlanPrices,
  serializeProviderPlanPrices,
  type PlanPriceCatalog,
  type PlanPriceProvider,
  type ProviderPlanPrices,
} from '@/utils/subscriptionPlanPrices';

export const SUBSCRIPTION_META_STORAGE_KEY = 'lgb_subscription_meta_v1';
/** Prices per provider and plan; nothing about any account. */
export const PLAN_PRICES_STORAGE_KEY = 'lgb_plan_prices_v1';
/** The last plan seen per credential, under the hash of its file name. */
export const DETECTED_PLAN_STORAGE_KEY = 'lgb_detected_plan_v1';
const DOWNLOAD_CONCURRENCY = 4;

export interface SubscriptionBillingEntry {
  meta: AuthFileSubscriptionMeta | null;
  /** The copy of the provider's plan prices in this file. Read `planPrices` for the current one. */
  planPrices: ProviderPlanPrices | null;
  /** `modified` of the file this was read from; 0 when the server did not report one. */
  modified: number;
  loaded: boolean;
}

interface SubscriptionBillingState {
  entries: Record<string, SubscriptionBillingEntry>;
  planPrices: PlanPriceCatalog;
  lastSeenPlanByName: Record<string, string>;
  /** Pass the complete credentials list: details of files not in it are forgotten. */
  hydrateForFiles: (files: readonly AuthFileItem[]) => Promise<void>;
  saveForFile: (file: AuthFileItem, meta: AuthFileSubscriptionMeta | null) => Promise<void>;
  /**
   * Write the providers whose prices changed to every auth file of that provider in `files`. A
   * provider left out of `next` is untouched; one with empty `plans` is cleared.
   */
  savePlanPrices: (next: PlanPriceCatalog, files: readonly AuthFileItem[]) => Promise<void>;
  /** Keep the plan a loaded quota revealed; null forgets it. */
  rememberDetectedPlan: (fileName: string, planKey: string | null) => void;
  /** Drop this session's entries; `forget` also removes the browser copy. */
  clear: (options?: { forget?: boolean }) => void;
}

/** `planPrices` stays raw: which plans are valid depends on the provider of the file. */
type StoredEntry = {
  meta: AuthFileSubscriptionMeta | null;
  planPrices: unknown;
  modified: number;
};

const storageId = (name: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(name))).slice(0, 32);

const modifiedOf = (file: AuthFileItem): number =>
  typeof file.modified === 'number' && Number.isFinite(file.modified) ? file.modified : 0;

const isRuntimeOnly = (file: AuthFileItem): boolean =>
  String(file.runtimeOnly ?? '').toLowerCase() === 'true';

/** Unavailable or damaged storage reads as empty: it only costs a download. */
const readJson = (key: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const writeJson = (key: string, value: Record<string, unknown>) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
};

const readStorage = (): Record<string, StoredEntry> =>
  Object.fromEntries(
    Object.entries(readJson(SUBSCRIPTION_META_STORAGE_KEY)).flatMap(([id, entry]) =>
      isRecord(entry) && typeof entry.modified === 'number'
        ? [
            [
              id,
              {
                meta: parseAuthFileSubscriptionMeta(entry.meta),
                planPrices: entry.plan_prices,
                modified: entry.modified,
              },
            ],
          ]
        : []
    )
  );

const writeStorage = (entries: Record<string, SubscriptionBillingEntry>) => {
  const stored = Object.fromEntries(
    Object.entries(entries)
      .filter(([, entry]) => entry.loaded && entry.modified > 0)
      .map(([name, { meta, planPrices, modified }]) => {
        const prices = serializeProviderPlanPrices(planPrices);
        return [
          storageId(name),
          {
            meta: serializeAuthFileSubscriptionMeta(meta),
            ...(prices ? { plan_prices: prices } : {}),
            modified,
          },
        ];
      })
  );
  writeJson(SUBSCRIPTION_META_STORAGE_KEY, stored);
};

const readPlanPrices = (): PlanPriceCatalog => {
  const stored = readJson(PLAN_PRICES_STORAGE_KEY);
  return Object.fromEntries(
    PLAN_PRICE_PROVIDERS.flatMap((provider) => {
      const prices = parseProviderPlanPrices(provider, stored[provider]);
      return prices ? [[provider, prices]] : [];
    })
  );
};

const writePlanPrices = (catalog: PlanPriceCatalog) =>
  writeJson(
    PLAN_PRICES_STORAGE_KEY,
    Object.fromEntries(
      PLAN_PRICE_PROVIDERS.flatMap((provider) => {
        const prices = serializeProviderPlanPrices(catalog[provider] ?? null);
        return prices ? [[provider, prices]] : [];
      })
    )
  );

type BillingPayload = Pick<SubscriptionBillingEntry, 'meta' | 'planPrices'>;

const readBillingFields = (
  source: Record<string, unknown>,
  provider: PlanPriceProvider | null
): BillingPayload => ({
  meta: parseAuthFileSubscriptionMeta(source.lgb_subscription),
  planPrices: provider && parseProviderPlanPrices(provider, source.lgb_plan_prices),
});

/** Only the `lgb_` fields leave this function. A file that is not JSON simply has none. */
const readBillingPayloadFromText = (
  text: string,
  provider: PlanPriceProvider | null
): BillingPayload => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) return readBillingFields(parsed, provider);
  } catch {
    // not JSON
  }
  return { meta: null, planPrices: null };
};

export const useSubscriptionBillingStore = create<SubscriptionBillingState>((set, get) => {
  let session = apiClient.getConnectionRevision();
  const inFlight = new Map<string, { modified: number; promise: Promise<void> }>();
  /** Bumped by every save, so a download that started before it cannot undo it. */
  const saves = new Map<string, number>();
  /** Providers whose cleared prices are still in some file; the next save writes them again. */
  const unsynced = new Set<PlanPriceProvider>();
  let planPricesLoaded = true;

  const reset = () => {
    session = apiClient.getConnectionRevision();
    inFlight.clear();
    saves.clear();
    unsynced.clear();
    planPricesLoaded = false;
    set({ entries: {}, planPrices: {}, lastSeenPlanByName: {} });
  };

  const ensureSession = () => {
    if (session !== apiClient.getConnectionRevision()) reset();
  };

  /** `reset` empties the catalog; the browser copy comes back with the next use. */
  const loadPlanPrices = () => {
    if (planPricesLoaded) return;
    planPricesLoaded = true;
    set({ planPrices: readPlanPrices() });
  };

  const mergePlanPrices = (
    catalog: PlanPriceCatalog,
    found: ReadonlyArray<[PlanPriceProvider | null, ProviderPlanPrices | null]>
  ): PlanPriceCatalog => {
    let next = catalog;
    for (const [provider, prices] of found) {
      if (!provider || !prices) continue;
      const newest = mergeProviderPlanPrices(next[provider], prices);
      if (newest !== next[provider]) next = { ...next, [provider]: newest };
    }
    return next;
  };

  const commit = (
    updates: Record<string, SubscriptionBillingEntry>,
    providers: ReadonlyMap<string, PlanPriceProvider | null>
  ) => {
    const updated = Object.entries(updates);
    if (updated.length === 0) return;
    set((state) => ({
      entries: { ...state.entries, ...updates },
      planPrices: mergePlanPrices(
        state.planPrices,
        updated.map(([name, entry]) => [providers.get(name) ?? null, entry.planPrices])
      ),
    }));
  };

  /** Bring back the last plan seen on each file, and drop the ones of files that are gone. */
  const loadLastSeenPlans = (names: ReadonlySet<string>) => {
    const stored = readJson(DETECTED_PLAN_STORAGE_KEY);
    const current = get().lastSeenPlanByName;
    const next: Record<string, string> = {};
    for (const name of names) {
      const plan = current[name] ?? stored[storageId(name)];
      if (typeof plan === 'string') next[name] = plan;
    }
    const same =
      Object.keys(next).length === Object.keys(current).length &&
      Object.entries(next).every(([name, plan]) => current[name] === plan);
    if (!same) set({ lastSeenPlanByName: next });
    if (Object.keys(stored).length > Object.keys(next).length) {
      writeJson(
        DETECTED_PLAN_STORAGE_KEY,
        Object.fromEntries(Object.entries(next).map(([name, plan]) => [storageId(name), plan]))
      );
    }
  };

  const download = async (
    name: string,
    modified: number,
    providers: ReadonlyMap<string, PlanPriceProvider | null>
  ) => {
    const revision = session;
    const save = saves.get(name) ?? 0;
    try {
      const text = await authFilesApi.downloadText(name);
      const payload = readBillingPayloadFromText(text, providers.get(name) ?? null);
      if (revision !== apiClient.getConnectionRevision() || save !== (saves.get(name) ?? 0)) return;
      commit({ [name]: { ...payload, modified, loaded: true } }, providers);
    } catch {
      // Billing details are optional; the next list read tries again.
    }
  };

  return {
    entries: {},
    planPrices: readPlanPrices(),
    lastSeenPlanByName: {},

    hydrateForFiles: async (files) => {
      ensureSession();
      loadPlanPrices();
      // An empty list is also what a page holds before it connects, so nothing is forgotten here.
      if (files.length === 0) return;
      const revision = session;

      const providers = new Map(files.map((file) => [file.name, planPriceProviderOf(file)]));
      const known = new Set(providers.keys());
      loadLastSeenPlans(known);
      const { entries, planPrices } = get();
      if (Object.keys(entries).some((name) => !known.has(name))) {
        set({
          entries: Object.fromEntries(Object.entries(entries).filter(([name]) => known.has(name))),
        });
      }

      let stored: Record<string, StoredEntry> | null = null;
      const ready: Record<string, SubscriptionBillingEntry> = {};
      const waiting: Promise<void>[] = [];
      const queue: Array<{ name: string; modified: number; done: () => void }> = [];

      for (const file of files) {
        if (isRuntimeOnly(file) || ready[file.name]) continue;
        const modified = modifiedOf(file);
        const provider = providers.get(file.name) ?? null;
        if (file.lgb_subscription !== undefined || file.lgb_plan_prices !== undefined) {
          ready[file.name] = { ...readBillingFields(file, provider), modified, loaded: true };
          continue;
        }
        const current = get().entries[file.name];
        if (current?.loaded && current.modified === modified) continue;

        stored ??= readStorage();
        const cached = stored[storageId(file.name)];
        if (modified > 0 && cached?.modified === modified) {
          ready[file.name] = {
            meta: cached.meta,
            planPrices: provider && parseProviderPlanPrices(provider, cached.planPrices),
            modified,
            loaded: true,
          };
          continue;
        }

        const pending = inFlight.get(file.name);
        if (pending?.modified === modified) {
          waiting.push(pending.promise);
          continue;
        }
        const promise = new Promise<void>((done) =>
          queue.push({ name: file.name, modified, done })
        );
        inFlight.set(file.name, { modified, promise });
        waiting.push(promise);
      }

      commit(ready, providers);

      const worker = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          if (revision === apiClient.getConnectionRevision())
            await download(job.name, job.modified, providers);
          if (inFlight.get(job.name)?.modified === job.modified) inFlight.delete(job.name);
          job.done();
        }
      };
      for (let index = 0; index < DOWNLOAD_CONCURRENCY; index += 1) void worker();
      await Promise.all(waiting);

      if (revision !== apiClient.getConnectionRevision()) return;
      writeStorage(get().entries);
      if (get().planPrices !== planPrices) writePlanPrices(get().planPrices);
    },

    saveForFile: async (file, meta) => {
      ensureSession();
      const revision = session;
      const payload = serializeAuthFileSubscriptionMeta(meta);
      await authFilesApi.patchFields(file.name, { lgb_subscription: payload });
      if (revision !== apiClient.getConnectionRevision()) return;
      saves.set(file.name, (saves.get(file.name) ?? 0) + 1);
      set(({ entries }) => ({
        entries: {
          ...entries,
          [file.name]: {
            meta: parseAuthFileSubscriptionMeta(payload),
            planPrices: entries[file.name]?.planPrices ?? null,
            modified: modifiedOf(file),
            loaded: true,
          },
        },
      }));
      writeStorage(get().entries);
      notifyAuthFilesChanged();
    },

    savePlanPrices: async (next, files) => {
      ensureSession();
      loadPlanPrices();
      const revision = session;
      let patched = false;
      let failure: { error: unknown } | null = null;

      for (const provider of PLAN_PRICE_PROVIDERS) {
        const plans = next[provider]?.plans;
        const current = get().planPrices[provider];
        if (!plans) continue;
        if (samePlanPrices(current?.plans ?? {}, plans) && !unsynced.has(provider)) continue;

        // Never older than what it replaces, even when another device's clock runs ahead.
        const updatedAt = Math.max(Date.now(), (current?.updatedAt ?? 0) + 1);
        const prices: ProviderPlanPrices = { updatedAt, plans };
        const payload = serializeProviderPlanPrices(prices);
        const targets = files.filter(
          (file) => !isRuntimeOnly(file) && planPriceProviderOf(file) === provider
        );
        const names = [...new Set(targets.map((file) => file.name))];
        const written: string[] = [];
        let rejected: { error: unknown } | null = null;
        for (const name of names) {
          try {
            await authFilesApi.patchFields(name, { lgb_plan_prices: payload });
            written.push(name);
          } catch (error: unknown) {
            rejected ??= { error };
          }
          // The remaining names belong to the server this save started on.
          if (revision !== apiClient.getConnectionRevision()) return;
        }

        // One file is enough to share new prices, because the newest copy wins. A cleared price
        // has no copy to win with, so a file that kept the old one would bring it back.
        const incomplete = rejected !== null && (written.length === 0 || payload === null);
        if (incomplete) failure ??= rejected;
        if (rejected !== null && written.length === 0) continue;
        if (incomplete) unsynced.add(provider);
        else unsynced.delete(provider);
        patched ||= written.length > 0;

        set((state) => ({
          planPrices: { ...state.planPrices, [provider]: prices },
          entries: {
            ...state.entries,
            ...Object.fromEntries(
              written.flatMap((name) => {
                const entry = state.entries[name];
                return entry ? [[name, { ...entry, planPrices: payload && prices }]] : [];
              })
            ),
          },
        }));
        writePlanPrices(get().planPrices);
      }

      if (patched) {
        writeStorage(get().entries);
        notifyAuthFilesChanged();
      }
      if (failure) throw failure.error;
    },

    rememberDetectedPlan: (fileName, planKey) => {
      const { [fileName]: previous, ...others } = get().lastSeenPlanByName;
      if ((previous ?? null) === planKey) return;
      set({ lastSeenPlanByName: planKey ? { ...others, [fileName]: planKey } : others });
      const stored = readJson(DETECTED_PLAN_STORAGE_KEY);
      if (planKey) stored[storageId(fileName)] = planKey;
      else delete stored[storageId(fileName)];
      writeJson(DETECTED_PLAN_STORAGE_KEY, stored);
    },

    clear: (options) => {
      reset();
      if (!options?.forget) return;
      try {
        for (const key of [
          SUBSCRIPTION_META_STORAGE_KEY,
          PLAN_PRICES_STORAGE_KEY,
          DETECTED_PLAN_STORAGE_KEY,
        ]) {
          window.localStorage.removeItem(key);
        }
      } catch {
        // ignore
      }
    },
  };
});
