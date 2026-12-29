/**
 * Default subscription prices per provider plan, and which plan a credential is on.
 *
 * Prices are stored in the auth files of their provider as `lgb_plan_prices`. Every file of a
 * provider gets the same copy; when copies differ, the newest edit wins.
 */

import type { AuthFileItem } from '@/types';
import { isRecord } from '@/utils/helpers';
import { normalizeOAuthProviderKey } from '@/utils/providerKeys';
import { normalizePlanType } from '@/utils/quota/parsers';
import {
  BUSINESS_PREMIUM_CODEX_PLAN_TYPE,
  PRO_LITE_CODEX_PLAN_TYPES,
  PRO_MAX_CODEX_PLAN_TYPES,
} from '@/utils/quota/planTier';
import { resolveCodexPlanType } from '@/utils/quota/resolvers';
import {
  SUBSCRIPTION_CURRENCIES,
  parseBillingPeriod,
  parseCurrencyCode,
  parsePrice,
  parsePriceInput,
  type SubscriptionBillingPeriod,
} from '@/utils/subscriptionPrice';

export type PlanPriceProvider = 'codex' | 'claude' | 'antigravity';

export type PlanPriceEntry = {
  price: number;
  currency: string;
  billingPeriod: SubscriptionBillingPeriod;
};

/** Empty `plans` is a tombstone: it records that the prices were cleared, and when. */
export type ProviderPlanPrices = { updatedAt: number; plans: Record<string, PlanPriceEntry> };

export type PlanPriceCatalog = Partial<Record<PlanPriceProvider, ProviderPlanPrices>>;

export interface DetectedPlan {
  provider: PlanPriceProvider;
  planKey: string;
  labelKey: string;
}

export const PLAN_PRICE_PROVIDERS: readonly PlanPriceProvider[] = [
  'codex',
  'claude',
  'antigravity',
];

/** Paid plans only, cheapest first; the labels are the ones the quota cards use. */
export const PAID_PLANS: Record<PlanPriceProvider, readonly DetectedPlan[]> = {
  codex: [
    { provider: 'codex', planKey: 'plus', labelKey: 'codex_quota.plan_plus' },
    { provider: 'codex', planKey: 'prolite', labelKey: 'codex_quota.plan_prolite' },
    { provider: 'codex', planKey: 'pro', labelKey: 'codex_quota.plan_pro' },
    { provider: 'codex', planKey: 'promax', labelKey: 'codex_quota.plan_promax' },
    { provider: 'codex', planKey: 'team', labelKey: 'codex_quota.plan_team' },
    {
      provider: 'codex',
      planKey: 'business_premium',
      labelKey: 'codex_quota.plan_business_premium',
    },
  ],
  claude: [
    { provider: 'claude', planKey: 'plan_pro', labelKey: 'claude_quota.plan_pro' },
    { provider: 'claude', planKey: 'plan_max5', labelKey: 'claude_quota.plan_max5' },
    { provider: 'claude', planKey: 'plan_max20', labelKey: 'claude_quota.plan_max20' },
    { provider: 'claude', planKey: 'plan_team', labelKey: 'claude_quota.plan_team' },
  ],
  antigravity: [
    { provider: 'antigravity', planKey: 'pro', labelKey: 'antigravity_subscription.plan_pro' },
    {
      provider: 'antigravity',
      planKey: 'ultra-lite',
      labelKey: 'antigravity_subscription.plan_ultra_lite',
    },
    { provider: 'antigravity', planKey: 'ultra', labelKey: 'antigravity_subscription.plan_ultra' },
  ],
};

/** Identifies a plan across providers: "pro" exists in two of them. */
export const planId = (provider: PlanPriceProvider, planKey: string): string =>
  `${provider}:${planKey}`;

/* ------------------------------------------------------------ plan detection */

const asPlanPriceProvider = (value: unknown): PlanPriceProvider | null => {
  const key = normalizeOAuthProviderKey(String(value ?? ''));
  return PLAN_PRICE_PROVIDERS.find((provider) => provider === key) ?? null;
};

/** `providerType` is the quota source; "plugin" and null say nothing about the provider. */
export const planPriceProviderOf = (
  file: AuthFileItem,
  providerType?: string | null
): PlanPriceProvider | null =>
  asPlanPriceProvider(
    providerType && providerType !== 'plugin' ? providerType : (file.type ?? file.provider)
  );

const findPlan = (
  provider: PlanPriceProvider,
  planKey: string | null | undefined
): DetectedPlan | null => PAID_PLANS[provider].find((plan) => plan.planKey === planKey) ?? null;

/** A plan key, null for a plan that has no price here (free), undefined when nothing is known. */
type PlanReading = string | null | undefined;

const readCodexPlan = (value: unknown): PlanReading => {
  const plan = normalizePlanType(value);
  if (!plan) return undefined;
  if (PRO_LITE_CODEX_PLAN_TYPES.has(plan)) return 'prolite';
  if (PRO_MAX_CODEX_PLAN_TYPES.has(plan)) return 'promax';
  if (plan === BUSINESS_PREMIUM_CODEX_PLAN_TYPE) return 'business_premium';
  return findPlan('codex', plan)?.planKey ?? null;
};

/** What a loaded quota says about the plan. A plan it names always beats older sources. */
export const readLivePlanKey = (provider: PlanPriceProvider, quota: unknown): PlanReading => {
  if (!isRecord(quota)) return undefined;
  if (provider === 'codex') return readCodexPlan(quota.planType);
  const plan = normalizePlanType(
    provider === 'claude'
      ? quota.planType
      : isRecord(quota.subscription)
        ? quota.subscription.plan
        : null
  );
  // "Max" without 5x or 20x, and a tier this console does not know, leave the question open.
  if (!plan || plan === 'plan_max' || plan === 'unknown') return undefined;
  return findPlan(provider, plan)?.planKey ?? null;
};

/** What the credentials list says, before any quota is read. Antigravity says nothing. */
const readFilePlanKey = (provider: PlanPriceProvider, file: AuthFileItem): PlanReading => {
  if (provider === 'codex') return readCodexPlan(resolveCodexPlanType(file));
  if (provider !== 'claude') return undefined;
  const organization = normalizePlanType(file.organization_type);
  const tier = normalizePlanType(file.rate_limit_tier) ?? '';
  // A Team organization can carry a Max tier; the quota reads that as Team, so do the same.
  if (organization === 'claude_team') return 'plan_team';
  if (tier.endsWith('claude_max_20x')) return 'plan_max20';
  if (tier.endsWith('claude_max_5x')) return 'plan_max5';
  return organization === 'claude_pro' ? 'plan_pro' : undefined;
};

/** The paid plan a credential is on: loaded quota, then its file, then the last plan seen. */
export function resolveCredentialPlan(
  file: AuthFileItem,
  providerType: string | null | undefined,
  quota: unknown,
  cachedPlanKey?: string | null
): DetectedPlan | null {
  const provider = planPriceProviderOf(file, providerType);
  if (!provider) return null;
  let planKey = readLivePlanKey(provider, quota);
  if (planKey === undefined) planKey = readFilePlanKey(provider, file);
  if (planKey === undefined) planKey = cachedPlanKey;
  return findPlan(provider, planKey);
}

/* ------------------------------------------------------------- stored values */

/**
 * Read an `lgb_plan_prices` object. Unknown plans and invalid prices are dropped one by one; an
 * object left without plans still counts, because its date outranks older copies.
 */
export function parseProviderPlanPrices(
  provider: PlanPriceProvider,
  raw: unknown
): ProviderPlanPrices | null {
  if (!isRecord(raw) || !isRecord(raw.plans)) return null;
  const updatedAt = raw.updated_at;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  const plans: Record<string, PlanPriceEntry> = {};
  for (const { planKey } of PAID_PLANS[provider]) {
    const entry = raw.plans[planKey];
    if (!isRecord(entry)) continue;
    const price = parsePrice(entry.price);
    const currency = parseCurrencyCode(entry.currency);
    const billingPeriod = parseBillingPeriod(entry.billing_period);
    if (price !== null && currency && billingPeriod) {
      plans[planKey] = { price, currency, billingPeriod };
    }
  }
  return { updatedAt, plans };
}

/** The `lgb_plan_prices` payload. Cleared prices keep their date, so they outrank older copies. */
export function serializeProviderPlanPrices(
  entry: ProviderPlanPrices | null
): Record<string, unknown> | null {
  if (!entry) return null;
  return {
    updated_at: entry.updatedAt,
    plans: Object.fromEntries(
      Object.entries(entry.plans).map(([planKey, { price, currency, billingPeriod }]) => [
        planKey,
        { price, currency, billing_period: billingPeriod },
      ])
    ),
  };
}

/** The newer of two copies; on a tie, the first. */
export function mergeProviderPlanPrices<
  A extends ProviderPlanPrices | null | undefined,
  B extends ProviderPlanPrices | null | undefined,
>(a: A, b: B): A | B {
  if (!a) return b;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}

export const samePlanPrices = (
  a: Record<string, PlanPriceEntry>,
  b: Record<string, PlanPriceEntry>
): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(
    ([planKey, { price, currency, billingPeriod }]) =>
      b[planKey]?.price === price &&
      b[planKey].currency === currency &&
      b[planKey].billingPeriod === billingPeriod
  );

/* ---------------------------------------------------------------- edit form */

export interface PlanPriceRow {
  /** Raw input text; blank or 0 means "no price". */
  price: string;
  currency: string;
  billingPeriod: SubscriptionBillingPeriod;
}

/** A plan's row before it is edited. A blank one offers the currency already in use. */
export function planPriceRow(
  catalog: PlanPriceCatalog,
  provider: PlanPriceProvider,
  planKey: string
): PlanPriceRow {
  const entry = catalog[provider]?.plans[planKey];
  if (entry) return { ...entry, price: String(entry.price) };
  const inUse = [provider, ...PLAN_PRICE_PROVIDERS].flatMap((key) =>
    Object.values(catalog[key]?.plans ?? {})
  )[0];
  return {
    price: '',
    currency: inUse?.currency ?? SUBSCRIPTION_CURRENCIES[0],
    billingPeriod: 'monthly',
  };
}

/**
 * Apply edited rows, keyed by `planId`, to the catalog. Rows that were not edited keep the
 * catalog's value, so prices that arrive from another device while the form is open survive.
 */
export function applyPlanPriceEdits(
  catalog: PlanPriceCatalog,
  edits: Readonly<Record<string, PlanPriceRow>>
): { ok: true; catalog: PlanPriceCatalog } | { ok: false; invalid: string[] } {
  const next: PlanPriceCatalog = {};
  const invalid: string[] = [];
  for (const provider of PLAN_PRICE_PROVIDERS) {
    const plans = { ...catalog[provider]?.plans };
    for (const { planKey } of PAID_PLANS[provider]) {
      const id = planId(provider, planKey);
      const row = edits[id];
      if (!row) continue;
      const price = parsePriceInput(row.price);
      const currency = parseCurrencyCode(row.currency);
      if (price === null || !currency) invalid.push(id);
      else if (price > 0) plans[planKey] = { price, currency, billingPeriod: row.billingPeriod };
      else delete plans[planKey];
    }
    next[provider] = { updatedAt: catalog[provider]?.updatedAt ?? 0, plans };
  }
  return invalid.length > 0 ? { ok: false, invalid } : { ok: true, catalog: next };
}
