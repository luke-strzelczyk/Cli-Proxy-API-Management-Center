/**
 * Subscription details for a page that lists credentials: loads the typed values, resolves each
 * credential against its quota, and holds which one is open in the editor.
 */

import { useCallback, useEffect, useState } from 'react';
import { normalizeProviderKey } from '@/features/authFiles/constants';
import { useNow } from '@/hooks/useNow';
import { useSubscriptionBillingStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import {
  resolveCredentialSubscription,
  type AuthFileSubscriptionMeta,
  type ResolvedSubscriptionBilling,
} from '@/utils/subscriptionBilling';

/** Everything the editor needs, captured when it opens so a background refresh cannot move it. */
export interface SubscriptionEditTarget {
  file: AuthFileItem;
  providerType: string;
  /** Already masked. */
  displayName: string;
  meta: AuthFileSubscriptionMeta | null;
  /** What the provider reports on its own, without the typed values. */
  automatic: ResolvedSubscriptionBilling;
}

export function useSubscriptionBilling(files: AuthFileItem[]) {
  const now = useNow();
  const entries = useSubscriptionBillingStore((state) => state.entries);
  const hydrateForFiles = useSubscriptionBillingStore((state) => state.hydrateForFiles);
  const [editing, setEditing] = useState<SubscriptionEditTarget | null>(null);

  useEffect(() => {
    void hydrateForFiles(files);
  }, [files, hydrateForFiles]);

  const resolve = useCallback(
    (file: AuthFileItem, providerType: string | null, quota: unknown) =>
      resolveCredentialSubscription({
        file,
        providerType,
        meta: entries[file.name]?.meta,
        quota,
        nowMs: now,
      }),
    [entries, now]
  );

  const edit = useCallback(
    (file: AuthFileItem, providerType: string | null, displayName: string, quota: unknown) =>
      setEditing({
        file,
        // "plugin" is a quota source, not a provider; name the provider behind it.
        providerType:
          providerType && providerType !== 'plugin'
            ? providerType
            : normalizeProviderKey(String(file.type ?? file.provider ?? 'unknown')),
        displayName,
        meta: entries[file.name]?.meta ?? null,
        automatic: resolveCredentialSubscription({
          file,
          providerType,
          meta: null,
          quota,
          nowMs: now,
        }),
      }),
    [entries, now]
  );

  const closeEditor = useCallback(() => setEditing(null), []);

  return { now, resolve, editing, edit, closeEditor };
}
