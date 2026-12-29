/**
 * Subscription details for a page that lists credentials: loads the typed values, resolves each
 * credential against its quota and its plan's price, and holds which dialog is open.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isRuntimeOnlyAuthFile, normalizeProviderKey } from '@/features/authFiles/constants';
import { useNow } from '@/hooks/useNow';
import {
  useAuthStore,
  useFxRatesStore,
  useQuotaStore,
  useSubscriptionBillingStore,
} from '@/stores';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import {
  resolveCredentialSubscription,
  type AuthFileSubscriptionMeta,
  type ResolvedSubscriptionBilling,
} from '@/utils/subscriptionBilling';
import {
  planId,
  planPriceProviderOf,
  readLivePlanKey,
  resolveCredentialPlan,
} from '@/utils/subscriptionPlanPrices';
import { HOUR_MS } from '@/utils/time/durations';

/** The account dialog fades out (160ms) and returns focus before the next dialog takes it. */
const DIALOG_HANDOVER_MS = 200;

/** Everything the editor needs, captured when it opens so a background refresh cannot move it. */
export interface SubscriptionEditTarget {
  file: AuthFileItem;
  providerType: string;
  /** Already masked. */
  displayName: string;
  meta: AuthFileSubscriptionMeta | null;
  /** The credential without its typed values: what the provider reports and its plan's price. */
  automatic: ResolvedSubscriptionBilling;
}

export function useSubscriptionBilling(files: AuthFileItem[]) {
  const now = useNow();
  const entries = useSubscriptionBillingStore((state) => state.entries);
  const planPrices = useSubscriptionBillingStore((state) => state.planPrices);
  const lastSeenPlanByName = useSubscriptionBillingStore((state) => state.lastSeenPlanByName);
  const hydrateForFiles = useSubscriptionBillingStore((state) => state.hydrateForFiles);
  const rememberDetectedPlan = useSubscriptionBillingStore((state) => state.rememberDetectedPlan);
  const quotas = useQuotaStore(
    useShallow((state) => ({
      codex: state.codexQuota,
      claude: state.claudeQuota,
      antigravity: state.antigravityQuota,
    }))
  );
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const displayCurrency = useFxRatesStore((state) => state.displayCurrency);
  const setDisplayCurrency = useFxRatesStore((state) => state.setDisplayCurrency);
  const fxRates = useFxRatesStore((state) => state.rates);
  const ensureRates = useFxRatesStore((state) => state.ensureRates);
  const [editing, setEditing] = useState<SubscriptionEditTarget | null>(null);
  const [planPricesOpen, setPlanPricesOpen] = useState(false);
  const handover = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(handover.current), []);

  useEffect(() => {
    void hydrateForFiles(files);
  }, [files, hydrateForFiles]);

  // Prices keep their own currency until rates arrive. A page left open asks again every hour, and
  // the store skips the request while its rates are fresh.
  const hour = Math.floor(now / HOUR_MS);
  useEffect(() => {
    if (connected) void ensureRates();
  }, [connected, ensureRates, hour]);

  // After `hydrateForFiles`, which brings back the plans seen in earlier sessions.
  useEffect(() => {
    files.forEach((file) => {
      const provider = planPriceProviderOf(file);
      if (!provider || isRuntimeOnlyAuthFile(file)) return;
      const live = readLivePlanKey(provider, quotas[provider][getQuotaCacheKey(file)]);
      if (live !== undefined) rememberDetectedPlan(file.name, live);
    });
  }, [files, quotas, rememberDetectedPlan]);

  const activePlans = useMemo(() => {
    const active = new Set<string>();
    files.forEach((file) => {
      const provider = planPriceProviderOf(file);
      if (!provider || isRuntimeOnlyAuthFile(file)) return;
      const quota = quotas[provider][getQuotaCacheKey(file)];
      const plan = resolveCredentialPlan(file, provider, quota, lastSeenPlanByName[file.name]);
      if (plan) active.add(planId(plan.provider, plan.planKey));
    });
    return active;
  }, [files, lastSeenPlanByName, quotas]);

  const resolveWith = useCallback(
    (
      file: AuthFileItem,
      providerType: string | null,
      quota: unknown,
      meta: AuthFileSubscriptionMeta | null | undefined
    ) =>
      resolveCredentialSubscription({
        file,
        providerType,
        meta,
        quota,
        nowMs: now,
        planPrices,
        cachedPlanKey: lastSeenPlanByName[file.name],
      }),
    [lastSeenPlanByName, now, planPrices]
  );

  const resolve = useCallback(
    (file: AuthFileItem, providerType: string | null, quota: unknown) =>
      resolveWith(file, providerType, quota, entries[file.name]?.meta),
    [entries, resolveWith]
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
        automatic: resolveWith(file, providerType, quota, null),
      }),
    [entries, resolveWith]
  );

  const closeEditor = useCallback(() => setEditing(null), []);

  const openPlanPrices = useCallback(() => {
    if (!editing) {
      setPlanPricesOpen(true);
      return;
    }
    setEditing(null);
    window.clearTimeout(handover.current);
    handover.current = window.setTimeout(() => setPlanPricesOpen(true), DIALOG_HANDOVER_MS);
  }, [editing]);
  const closePlanPrices = useCallback(() => setPlanPricesOpen(false), []);

  return {
    now,
    resolve,
    editing,
    edit,
    closeEditor,
    planPrices,
    activePlans,
    planPricesOpen,
    openPlanPrices,
    closePlanPrices,
    displayCurrency,
    setDisplayCurrency,
    fxRates,
  };
}
