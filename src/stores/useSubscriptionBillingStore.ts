/**
 * Typed subscription details (paid-until date, price, renewal) of each credential.
 *
 * They live in the auth file itself as `lgb_subscription`. The credentials list does not return
 * that field, so it is read from the downloaded file: everything else in the download, tokens
 * included, is dropped at once. The result is cached against the file's modification time, so an
 * unchanged file is downloaded once per browser. The browser copy holds only the parsed details
 * under a hash of the file name, because file names contain e-mail addresses.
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

export const SUBSCRIPTION_META_STORAGE_KEY = 'lgb_subscription_meta_v1';
const DOWNLOAD_CONCURRENCY = 4;

export interface SubscriptionBillingEntry {
  meta: AuthFileSubscriptionMeta | null;
  /** `modified` of the file this was read from; 0 when the server did not report one. */
  modified: number;
  loaded: boolean;
}

interface SubscriptionBillingState {
  entries: Record<string, SubscriptionBillingEntry>;
  /** Pass the complete credentials list: details of files not in it are forgotten. */
  hydrateForFiles: (files: readonly AuthFileItem[]) => Promise<void>;
  saveForFile: (file: AuthFileItem, meta: AuthFileSubscriptionMeta | null) => Promise<void>;
  /** Drop this session's entries; `forget` also removes the browser copy. */
  clear: (options?: { forget?: boolean }) => void;
}

type StoredEntry = { meta: AuthFileSubscriptionMeta | null; modified: number };

const storageId = (name: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(name))).slice(0, 32);

const modifiedOf = (file: AuthFileItem): number =>
  typeof file.modified === 'number' && Number.isFinite(file.modified) ? file.modified : 0;

const isRuntimeOnly = (file: AuthFileItem): boolean =>
  String(file.runtimeOnly ?? '').toLowerCase() === 'true';

const readStorage = (): Record<string, StoredEntry> => {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(SUBSCRIPTION_META_STORAGE_KEY) ?? '{}'
    );
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([id, entry]) =>
        isRecord(entry) && typeof entry.modified === 'number'
          ? [[id, { meta: parseAuthFileSubscriptionMeta(entry.meta), modified: entry.modified }]]
          : []
      )
    );
  } catch {
    return {}; // unavailable or damaged storage only costs a download
  }
};

const writeStorage = (entries: Record<string, SubscriptionBillingEntry>) => {
  const stored = Object.fromEntries(
    Object.entries(entries)
      .filter(([, entry]) => entry.loaded && entry.modified > 0)
      .map(([name, { meta, modified }]) => [
        storageId(name),
        { meta: serializeAuthFileSubscriptionMeta(meta), modified },
      ])
  );
  try {
    window.localStorage.setItem(SUBSCRIPTION_META_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // ignore
  }
};

/** Only `lgb_subscription` leaves this function. A file that is not JSON simply has none. */
const readMetaFromText = (text: string): AuthFileSubscriptionMeta | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parseAuthFileSubscriptionMeta(parsed.lgb_subscription) : null;
  } catch {
    return null;
  }
};

export const useSubscriptionBillingStore = create<SubscriptionBillingState>((set, get) => {
  let session = apiClient.getConnectionRevision();
  const inFlight = new Map<string, { modified: number; promise: Promise<void> }>();
  /** Bumped by every save, so a download that started before it cannot undo it. */
  const saves = new Map<string, number>();

  const reset = () => {
    session = apiClient.getConnectionRevision();
    inFlight.clear();
    saves.clear();
    set({ entries: {} });
  };

  const ensureSession = () => {
    if (session !== apiClient.getConnectionRevision()) reset();
  };

  const commit = (updates: Record<string, SubscriptionBillingEntry>) => {
    if (Object.keys(updates).length === 0) return;
    set((state) => ({ entries: { ...state.entries, ...updates } }));
  };

  const download = async (name: string, modified: number) => {
    const revision = session;
    const save = saves.get(name) ?? 0;
    try {
      const meta = readMetaFromText(await authFilesApi.downloadText(name));
      if (revision !== apiClient.getConnectionRevision() || save !== (saves.get(name) ?? 0)) return;
      commit({ [name]: { meta, modified, loaded: true } });
    } catch {
      // Billing details are optional; the next list read tries again.
    }
  };

  return {
    entries: {},

    hydrateForFiles: async (files) => {
      ensureSession();
      // An empty list is also what a page holds before it connects, so nothing is forgotten here.
      if (files.length === 0) return;
      const revision = session;

      const known = new Set(files.map((file) => file.name));
      const { entries } = get();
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
        if (file.lgb_subscription !== undefined) {
          const meta = parseAuthFileSubscriptionMeta(file.lgb_subscription);
          ready[file.name] = { meta, modified, loaded: true };
          continue;
        }
        const current = get().entries[file.name];
        if (current?.loaded && current.modified === modified) continue;

        stored ??= readStorage();
        const cached = stored[storageId(file.name)];
        if (modified > 0 && cached?.modified === modified) {
          ready[file.name] = { ...cached, loaded: true };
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

      commit(ready);

      const worker = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          if (revision === apiClient.getConnectionRevision())
            await download(job.name, job.modified);
          if (inFlight.get(job.name)?.modified === job.modified) inFlight.delete(job.name);
          job.done();
        }
      };
      for (let index = 0; index < DOWNLOAD_CONCURRENCY; index += 1) void worker();
      await Promise.all(waiting);

      if (revision === apiClient.getConnectionRevision()) writeStorage(get().entries);
    },

    saveForFile: async (file, meta) => {
      ensureSession();
      const revision = session;
      const payload = serializeAuthFileSubscriptionMeta(meta);
      await authFilesApi.patchFields(file.name, { lgb_subscription: payload });
      if (revision !== apiClient.getConnectionRevision()) return;
      saves.set(file.name, (saves.get(file.name) ?? 0) + 1);
      commit({
        [file.name]: {
          meta: parseAuthFileSubscriptionMeta(payload),
          modified: modifiedOf(file),
          loaded: true,
        },
      });
      writeStorage(get().entries);
      notifyAuthFilesChanged();
    },

    clear: (options) => {
      reset();
      if (!options?.forget) return;
      try {
        window.localStorage.removeItem(SUBSCRIPTION_META_STORAGE_KEY);
      } catch {
        // ignore
      }
    },
  };
});
