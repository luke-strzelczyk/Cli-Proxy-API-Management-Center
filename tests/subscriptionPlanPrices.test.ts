import { describe, expect, test } from 'bun:test';
import type { AuthFileItem } from '@/types';
import {
  buildSubscriptionMeta,
  resolveCredentialSubscription,
  subscriptionFormValues,
  type AuthFileSubscriptionMeta,
} from '@/utils/subscriptionBilling';
import {
  PAID_PLANS,
  applyPlanPriceEdits,
  mergeProviderPlanPrices,
  parseProviderPlanPrices,
  planPriceRow,
  readLivePlanKey,
  resolveCredentialPlan,
  serializeProviderPlanPrices,
  type PlanPriceCatalog,
  type PlanPriceEntry,
} from '@/utils/subscriptionPlanPrices';

const now = new Date(2026, 11, 29, 12).getTime();
const codexFile = (plan?: string): AuthFileItem => ({
  name: 'codex.json',
  type: 'codex',
  ...(plan ? { id_token: { plan_type: plan } } : {}),
});
const claudeFile = (fields: Record<string, unknown> = {}): AuthFileItem => ({
  name: 'claude.json',
  type: 'claude',
  ...fields,
});
const antigravityFile: AuthFileItem = { name: 'ag.json', type: 'antigravity' };
const pln = (price: number): PlanPriceEntry => ({
  price,
  currency: 'PLN',
  billingPeriod: 'monthly',
});
const catalog: PlanPriceCatalog = {
  codex: {
    updatedAt: 10,
    plans: { prolite: pln(400), pro: { price: 200, currency: 'EUR', billingPeriod: 'yearly' } },
  },
  antigravity: { updatedAt: 10, plans: { ultra: pln(900) } },
};
const planKey = (...args: Parameters<typeof resolveCredentialPlan>) =>
  resolveCredentialPlan(...args)?.planKey ?? null;

describe('plan detection', () => {
  test.each([
    ['plus', 'plus', 'codex_quota.plan_plus'],
    ['prolite', 'prolite', 'codex_quota.plan_prolite'],
    ['pro-lite', 'prolite', 'codex_quota.plan_prolite'],
    ['PRO_LITE', 'prolite', 'codex_quota.plan_prolite'],
    ['pro', 'pro', 'codex_quota.plan_pro'],
    ['promax', 'promax', 'codex_quota.plan_promax'],
    ['pro_max', 'promax', 'codex_quota.plan_promax'],
    ['team', 'team', 'codex_quota.plan_team'],
    ['self_serve_business_prolite', 'business_premium', 'codex_quota.plan_business_premium'],
  ])('Codex %s is %s, from the id_token and from the quota', (raw, key, labelKey) => {
    const plan = { provider: 'codex' as const, planKey: key, labelKey };
    expect(resolveCredentialPlan(codexFile(raw), 'codex', undefined)).toEqual(plan);
    expect(resolveCredentialPlan(codexFile(), 'codex', { planType: raw })).toEqual(plan);
  });

  test('a loaded quota beats the id_token, also when it says the plan is free', () => {
    expect(planKey(codexFile('prolite'), 'codex', { planType: 'pro' })).toBe('pro');
    expect(planKey(codexFile('pro'), 'codex', { planType: 'free' }, 'pro')).toBeNull();
    expect(planKey(codexFile('prolite'), 'codex', { status: 'loading' })).toBe('prolite');
  });

  test.each([
    [{ rate_limit_tier: 'default_claude_max_20x' }, 'plan_max20'],
    [{ rate_limit_tier: 'default_claude_max_5x' }, 'plan_max5'],
    [{ organization_type: 'claude_team' }, 'plan_team'],
    [{ organization_type: 'claude_pro', rate_limit_tier: 'default_claude_ai' }, 'plan_pro'],
    // The quota reads this combination as Team too (tests/claudePlanType.test.ts).
    [{ organization_type: 'claude_team', rate_limit_tier: 'default_claude_max_5x' }, 'plan_team'],
    [{ rate_limit_tier: 'default_claude_ai' }, null],
    [{}, null],
  ])('Claude reads %j before any quota as %s', (fields, expected) => {
    expect(planKey(claudeFile(fields), 'claude', undefined)).toBe(expected);
  });

  test('Claude follows the quota, and an unspecific Max falls back to the tier', () => {
    const max5 = claudeFile({ rate_limit_tier: 'default_claude_max_5x' });
    expect(planKey(max5, 'claude', { planType: 'plan_max20' })).toBe('plan_max20');
    expect(planKey(max5, 'claude', { planType: 'plan_free' })).toBeNull();
    expect(planKey(max5, 'claude', { planType: 'plan_max' })).toBe('plan_max5');
  });

  test('Antigravity follows the quota and otherwise the plan last seen', () => {
    for (const plan of ['pro', 'ultra-lite', 'ultra']) {
      expect(planKey(antigravityFile, 'antigravity', { subscription: { plan } })).toBe(plan);
    }
    expect(planKey(antigravityFile, 'antigravity', undefined)).toBeNull();
    expect(planKey(antigravityFile, 'antigravity', undefined, 'ultra')).toBe('ultra');
    expect(planKey(antigravityFile, 'antigravity', undefined, 'plan_max20')).toBeNull();
    const quota = { subscription: { plan: 'pro' } };
    expect(planKey(antigravityFile, 'antigravity', quota, 'ultra')).toBe('pro');
  });

  test('tells "free" apart from "not known"', () => {
    expect(readLivePlanKey('antigravity', { subscription: { plan: 'free' } })).toBeNull();
    expect(readLivePlanKey('antigravity', { subscription: { plan: 'unknown' } })).toBeUndefined();
    expect(readLivePlanKey('codex', undefined)).toBeUndefined();
  });

  test('names the provider behind a plugin quota and ignores other providers', () => {
    expect(planKey(codexFile('pro'), 'plugin', undefined)).toBe('pro');
    expect(planKey(codexFile('pro'), null, undefined)).toBe('pro');
    expect(planKey({ name: 'k.json', type: 'kimi' }, 'kimi', { planType: 'pro' })).toBeNull();
  });
});

describe('price resolution', () => {
  const resolve = (
    file: AuthFileItem,
    meta: AuthFileSubscriptionMeta | null = null,
    quota?: unknown,
    cachedPlanKey?: string
  ) =>
    resolveCredentialSubscription({
      file,
      providerType: file.type,
      meta,
      quota,
      nowMs: now,
      planPrices: catalog,
      cachedPlanKey,
    });

  test('switching from Pro 100 to Pro 200 switches the price, currency and cycle', () => {
    const file = codexFile('prolite');
    expect(resolve(file)).toMatchObject({
      price: 400,
      currency: 'PLN',
      billingPeriod: 'monthly',
      priceSource: 'plan',
      hasAnyData: true,
      hasManualData: false,
      severity: 'ok',
    });
    expect(resolve(file, null, { planType: 'pro' })).toMatchObject({
      price: 200,
      currency: 'EUR',
      billingPeriod: 'yearly',
      priceSource: 'plan',
    });
  });

  test('a typed price overrides the plan, which stays known; clearing it falls back', () => {
    const file = codexFile('pro');
    expect(resolve(file, { price: 99, currency: 'USD' })).toMatchObject({
      price: 99,
      currency: 'USD',
      billingPeriod: 'monthly',
      priceSource: 'manual',
      planPrice: catalog.codex!.plans.pro,
    });
    expect(resolve(file, { paidUntil: '2027-01-15' })).toMatchObject({
      price: 200,
      priceSource: 'plan',
      paidUntilSource: 'manual',
    });
  });

  test('a plan without a price, and Antigravity by its last seen plan', () => {
    expect(resolve(codexFile('team'))).toMatchObject({
      price: null,
      priceSource: null,
      planPrice: null,
      detectedPlan: { planKey: 'team' },
      hasAnyData: false,
    });
    expect(resolve(antigravityFile).price).toBeNull();
    expect(resolve(antigravityFile, null, undefined, 'ultra').price).toBe(900);
  });

  test('saving only a date keeps the account on its plan price', () => {
    const automatic = resolve(codexFile('pro'));
    const values = subscriptionFormValues(null, automatic);
    expect(values).toMatchObject({ price: '', currency: 'EUR', billingPeriod: 'yearly' });
    const result = buildSubscriptionMeta(
      { ...values, paidUntil: '2027-01-15' },
      automatic,
      'codex'
    );
    expect(result).toEqual({
      ok: true,
      meta: {
        paidUntil: '2027-01-15',
        price: null,
        currency: null,
        billingPeriod: null,
        autoRenew: null,
      },
    });
    const meta = result.ok ? result.meta : null;
    expect(resolve(codexFile('prolite'), meta).price).toBe(400);
  });

  test('renewal can be set on a plan price, but its default is not stored', () => {
    const automatic = resolve(antigravityFile, null, undefined, 'ultra');
    const values = subscriptionFormValues(null, automatic);
    expect(buildSubscriptionMeta(values, automatic, 'antigravity')).toEqual({
      ok: true,
      meta: null,
    });
    expect(
      buildSubscriptionMeta(
        { ...values, autoRenew: false, autoRenewChosen: true },
        automatic,
        'antigravity'
      )
    ).toMatchObject({ ok: true, meta: { autoRenew: false, price: null } });
  });
});

describe('stored plan prices', () => {
  test('a round trip keeps every plan of every provider', () => {
    for (const plans of Object.values(PAID_PLANS)) {
      const { provider } = plans[0];
      const prices = {
        updatedAt: 5,
        plans: Object.fromEntries(plans.map((plan, index) => [plan.planKey, pln(index + 1)])),
      };
      const stored = JSON.parse(JSON.stringify(serializeProviderPlanPrices(prices)));
      expect(parseProviderPlanPrices(provider, stored)).toEqual(prices);
    }
  });

  test('invalid entries are dropped one by one', () => {
    const good = { price: 100, currency: 'pln', billing_period: 'monthly' };
    const parse = (plans: unknown, updated_at: unknown = 5) =>
      parseProviderPlanPrices('codex', { updated_at, plans });
    expect(
      parse({
        pro: good,
        plus: { ...good, price: 0 },
        team: { ...good, currency: 'zloty' },
        promax: { ...good, billing_period: 'weekly' },
        prolite: 400,
        free: good,
        plan_max20: good,
      })
    ).toEqual({ updatedAt: 5, plans: { pro: pln(100) } });
    expect(parse({ pro: good }, 'today')).toBeNull();
    expect(parse({ pro: good }, Infinity)).toBeNull();
    expect(parse({}, undefined)).toEqual({ updatedAt: 5, plans: {} });
    for (const plans of [undefined, null, [], 'none']) expect(parse(plans)).toBeNull();
    expect(parseProviderPlanPrices('codex', { plans: {} })).toBeNull();
    expect(parseProviderPlanPrices('codex', null)).toBeNull();
  });

  test('cleared prices keep their date in a round trip; only a missing entry is null', () => {
    const cleared = { updatedAt: 5, plans: {} };
    expect(serializeProviderPlanPrices(cleared)).toEqual({ updated_at: 5, plans: {} });
    expect(parseProviderPlanPrices('codex', serializeProviderPlanPrices(cleared))).toEqual(cleared);
    expect(serializeProviderPlanPrices(null)).toBeNull();
  });

  test('the newest copy wins', () => {
    const older = { updatedAt: 1, plans: { pro: pln(1) } };
    const newer = { updatedAt: 2, plans: { pro: pln(2) } };
    expect(mergeProviderPlanPrices(older, newer)).toBe(newer);
    expect(mergeProviderPlanPrices(newer, older)).toBe(newer);
    expect(mergeProviderPlanPrices(null, older)).toBe(older);
    expect(mergeProviderPlanPrices(older, null)).toBe(older);
  });

  test('clearing counts as an edit: the newer of a clear and a price wins', () => {
    const cleared = (updatedAt: number) => ({ updatedAt, plans: {} });
    const priced = { updatedAt: 2, plans: { pro: pln(2) } };
    expect(mergeProviderPlanPrices(priced, cleared(3)).plans).toEqual({});
    expect(mergeProviderPlanPrices(cleared(3), priced).plans).toEqual({});
    expect(mergeProviderPlanPrices(cleared(1), priced)).toBe(priced);
    expect(mergeProviderPlanPrices(priced, cleared(1))).toBe(priced);
  });
});

describe('plan price form', () => {
  const row = (price: string) => ({ price, currency: 'PLN', billingPeriod: 'monthly' as const });

  test('a blank row offers the currency in use', () => {
    expect(planPriceRow(catalog, 'codex', 'pro')).toMatchObject({ price: '200', currency: 'EUR' });
    expect(planPriceRow({}, 'codex', 'pro')).toEqual(row(''));
    const euro = { codex: { updatedAt: 1, plans: { pro: { ...pln(1), currency: 'EUR' } } } };
    expect(planPriceRow(euro, 'claude', 'plan_pro').currency).toBe('EUR');
  });

  test('blank and 0 clear a price, cents are rounded, other rows stay', () => {
    const result = applyPlanPriceEdits(catalog, {
      'codex:pro': row('0'),
      'claude:plan_pro': row('89.999'),
      'antigravity:ultra': row(' '),
    });
    expect(result).toEqual({
      ok: true,
      catalog: {
        codex: { updatedAt: 10, plans: { prolite: pln(400) } },
        claude: { updatedAt: 0, plans: { plan_pro: pln(90) } },
        antigravity: { updatedAt: 10, plans: {} },
      },
    });
  });

  test('names every row with an unusable price', () => {
    expect(
      applyPlanPriceEdits(catalog, {
        'codex:pro': row('-1'),
        'codex:plus': row('abc'),
        'claude:plan_pro': row('10'),
      })
    ).toEqual({ ok: false, invalid: ['codex:plus', 'codex:pro'] });
  });
});
