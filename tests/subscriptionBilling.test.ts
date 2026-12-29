import { describe, expect, test } from 'bun:test';
import {
  buildTimelineLanes,
  projectSubscriptionBoundary,
  type TimelineLane,
} from '@/features/quota/quotaTimelineModel';
import { CODEX_CONFIG, parseCodexSubscriptionInfo } from '@/features/quota/providers/codex/data';
import {
  buildSubscriptionMeta,
  extractWeeklyQuotaWindow,
  formatPaidUntilCountdown,
  formatPaidUntilDate,
  formatSubscriptionDisplayPrice,
  formatSubscriptionPrice,
  parseAuthFileSubscriptionMeta,
  parsePaidUntilMs,
  resolveCredentialSubscription,
  serializeAuthFileSubscriptionMeta,
  subscriptionFormValues,
  summarizeSubscriptions,
  type AuthFileSubscriptionMeta,
} from '@/utils/subscriptionBilling';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';

const now = new Date(2026, 11, 29, 12).getTime();
const local = (year: number, month: number, day: number, hour = 0) =>
  new Date(year, month - 1, day, hour).getTime();

const weeklyQuota = (id: string, resetAtMs: number, usedPercent: number | null = 37) => ({
  status: 'success',
  windows: [
    { id: 'five-hour', usedPercent: 10, resetAtMs: now + HOUR_MS, periodHours: 5 },
    { id, usedPercent, resetAtMs, periodHours: 168 },
  ],
});

const resolve = (
  providerType: string,
  meta: AuthFileSubscriptionMeta | null,
  quota: unknown = undefined,
  file: Record<string, unknown> = {}
) =>
  resolveCredentialSubscription({
    file: { name: 'account.json', type: providerType, ...file },
    providerType,
    meta,
    quota,
    nowMs: now,
  });

describe('stored subscription details', () => {
  const stored = {
    paid_until: '2027-01-15',
    price: 400,
    currency: 'PLN',
    billing_period: 'monthly',
    auto_renew: false,
  };

  test('round-trips through the auth-file payload', () => {
    const meta = parseAuthFileSubscriptionMeta(stored);
    expect(meta).toEqual({
      paidUntil: '2027-01-15',
      price: 400,
      currency: 'PLN',
      billingPeriod: 'monthly',
      autoRenew: false,
    });
    expect(serializeAuthFileSubscriptionMeta(meta)).toEqual(stored);
  });

  test('drops invalid fields one by one and keeps the rest', () => {
    for (const paid_until of ['15.01.2027', '2027-02-30', '2027-13-01', 'soon', 1785902974]) {
      expect(parseAuthFileSubscriptionMeta({ paid_until, price: 20 })).toMatchObject({
        paidUntil: null,
        price: 20,
      });
    }
    for (const price of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, '400']) {
      expect(parseAuthFileSubscriptionMeta({ price, currency: 'eur' })).toMatchObject({
        price: null,
        currency: 'EUR',
      });
    }
    expect(
      parseAuthFileSubscriptionMeta({
        price: 1,
        currency: 'zloty',
        billing_period: 'weekly',
        auto_renew: 'true',
      })
    ).toMatchObject({ currency: null, billingPeriod: null, autoRenew: null });
  });

  test('accepts an ISO timestamp', () => {
    expect(parseAuthFileSubscriptionMeta({ paid_until: '2027-01-15T10:00:00Z' })?.paidUntil).toBe(
      '2027-01-15T10:00:00Z'
    );
  });

  test('is null when nothing usable is stored', () => {
    for (const raw of [null, undefined, 'x', [], {}, { price: 0 }, { access_token: 'secret' }]) {
      expect(parseAuthFileSubscriptionMeta(raw)).toBeNull();
    }
    expect(serializeAuthFileSubscriptionMeta(null)).toBeNull();
    expect(serializeAuthFileSubscriptionMeta({ price: null, autoRenew: null })).toBeNull();
  });
});

describe('paid-until instants', () => {
  test('a plain date covers its whole local day', () => {
    expect(parsePaidUntilMs('2027-01-15')).toBe(new Date(2027, 0, 15, 23, 59, 59, 999).getTime());
    expect(parsePaidUntilMs('2027-02-30')).toBeNull();
  });

  test('timestamps and Unix seconds are exact', () => {
    expect(parsePaidUntilMs('2027-01-15T10:00:00Z')).toBe(Date.UTC(2027, 0, 15, 10));
    expect(parsePaidUntilMs(1_800_000_000)).toBe(1_800_000_000_000);
    expect(parsePaidUntilMs(null)).toBeNull();
    expect(parsePaidUntilMs('')).toBeNull();
  });

  test('the paid day itself is not expired, the next one is', () => {
    expect(resolve('claude', { paidUntil: '2026-12-29' })).toMatchObject({
      isExpired: false,
      daysRemaining: 0,
      paidUntilDate: '2026-12-29',
    });
    expect(resolve('claude', { paidUntil: '2026-12-28' })).toMatchObject({
      isExpired: true,
      daysRemaining: -1,
      severity: 'expired',
    });
  });
});

describe('Codex subscription payload', () => {
  test('reads renewal, period and currency next to the date', () => {
    expect(
      parseCodexSubscriptionInfo({
        active_until: '2027-01-15T10:00:00Z',
        will_renew: true,
        billing_period: 'monthly',
        billing_currency: 'PLN',
        entitlement: { renews_at: '2027-01-14T10:00:00Z', cancels_at: null },
      })
    ).toEqual({
      activeUntil: '2027-01-15T10:00:00Z',
      willRenew: true,
      billingPeriod: 'monthly',
      currency: 'PLN',
    });
  });

  test('a scheduled cancellation outranks will_renew', () => {
    const cancelled = { will_renew: true, entitlement: { cancels_at: '2027-01-15T10:00:00Z' } };
    expect(parseCodexSubscriptionInfo(cancelled)?.willRenew).toBe(false);
    for (const cancels_at of [null, '', 0]) {
      expect(
        parseCodexSubscriptionInfo({ will_renew: true, entitlement: { cancels_at } })?.willRenew
      ).toBe(true);
    }
  });

  test('falls back to the entitlement and the last active subscription', () => {
    expect(
      parseCodexSubscriptionInfo(
        JSON.stringify({
          entitlement: {
            expires_at: '2027-01-16T10:00:00Z',
            billing_period: 'yearly',
            billing_currency: 'usd',
          },
          last_active_subscription: { will_renew: false },
        })
      )
    ).toEqual({
      activeUntil: '2027-01-16T10:00:00Z',
      willRenew: false,
      billingPeriod: 'yearly',
      currency: 'USD',
    });
    expect(parseCodexSubscriptionInfo('not json')).toBeNull();
  });

  test('reaches the quota state', () => {
    const state = CODEX_CONFIG.buildSuccessState({
      planType: 'pro',
      subscriptionActiveUntil: '2027-01-15T10:00:00Z',
      subscriptionWillRenew: false,
      subscriptionBillingPeriod: 'monthly',
      subscriptionCurrency: 'PLN',
      creditBalance: null,
      creditsUnlimited: false,
      rateLimitResetCreditsAvailableCount: null,
      rateLimitResetCreditsApplicableAvailableCount: null,
      rateLimitResetCredits: [],
      rateLimitResetCreditsError: '',
      windows: [],
    });
    expect(resolve('codex', null, state)).toMatchObject({
      paidUntilSource: 'api',
      autoRenew: false,
      currency: 'PLN',
      billingPeriod: 'monthly',
      hasManualData: false,
      price: null,
    });
  });
});

describe('typed values over provider values', () => {
  const quota = {
    status: 'success',
    windows: [],
    subscriptionActiveUntil: '2027-01-20T10:00:00Z',
    subscriptionWillRenew: true,
    subscriptionBillingPeriod: 'monthly',
    subscriptionCurrency: 'PLN',
  };

  test('override field by field', () => {
    expect(resolve('codex', { price: 400 }, quota)).toMatchObject({
      paidUntilMs: Date.UTC(2027, 0, 20, 10),
      paidUntilSource: 'api',
      price: 400,
      currency: 'PLN',
      autoRenew: true,
      hasManualData: true,
    });
    expect(
      resolve('codex', { paidUntil: '2027-01-10', autoRenew: false, currency: 'EUR' }, quota)
    ).toMatchObject({
      paidUntilDate: '2027-01-10',
      paidUntilSource: 'manual',
      autoRenew: false,
      currency: 'EUR',
    });
  });

  test('the id_token date is used before the first quota read', () => {
    const file = {
      id_token: {
        'https://api.openai.com/auth': {
          chatgpt_subscription_active_until: '2027-01-20T10:00:00Z',
        },
      },
    };
    expect(resolve('codex', null, undefined, file)).toMatchObject({
      paidUntilMs: Date.UTC(2027, 0, 20, 10),
      paidUntilSource: 'api',
      autoRenew: null,
    });
    // Only Codex carries that claim.
    expect(resolve('claude', null, undefined, file).hasAnyData).toBe(false);
  });

  test('a past id_token date is stale, not proof of expiry; a past live date is', () => {
    const past = '2026-12-01T10:00:00Z';
    const file = { id_token: { chatgpt_subscription_active_until: past } };
    expect(resolve('codex', null, undefined, file).severity).toBe('none');
    expect(resolve('codex', null, { ...quota, subscriptionActiveUntil: past }, file).severity).toBe(
      'expired'
    );
  });

  test('nothing known resolves to an empty monthly subscription', () => {
    expect(resolve('claude', null)).toMatchObject({
      hasAnyData: false,
      hasManualData: false,
      billingPeriod: 'monthly',
      severity: 'none',
      daysRemaining: null,
    });
  });
});

describe('weekly window', () => {
  test('prefers the account window over model windows of the same length', () => {
    for (const [provider, id] of [
      ['codex', 'weekly'],
      ['claude', 'seven-day'],
    ]) {
      const quota = {
        windows: [
          { id: 'model', usedPercent: 99, resetAtMs: now + 6 * DAY_MS, periodHours: 168 },
          { id, usedPercent: 37, resetAtMs: now + 4 * DAY_MS, periodHours: 168 },
        ],
      };
      expect(extractWeeklyQuotaWindow(provider, quota)).toEqual({
        resetAtMs: now + 4 * DAY_MS,
        remainingPercent: 63,
      });
    }
  });

  test('Antigravity takes the pool that resets last', () => {
    const bucket = (days: number, remainingFraction: number, periodHours = 168) => ({
      resetAtMs: now + days * DAY_MS,
      remainingFraction,
      periodHours,
    });
    const quota = {
      groups: [
        { buckets: [bucket(0.1, 1, 5), bucket(2, 0.2)] },
        { buckets: [bucket(5, 0.63)] },
        {},
      ],
    };
    expect(extractWeeklyQuotaWindow('antigravity', quota)).toEqual({
      resetAtMs: now + 5 * DAY_MS,
      remainingPercent: 63,
    });
  });

  test('reads the other providers on their own terms', () => {
    const resetAtMs = now + 3 * DAY_MS;
    const expected = { resetAtMs, remainingPercent: 75 };
    expect(
      extractWeeklyQuotaWindow('kimi', {
        rows: [
          { used: 25, limit: 100, resetAtMs, periodHours: 168 },
          { used: 1, limit: 100, resetAtMs: now + 20 * DAY_MS, periodHours: 720 },
        ],
      })
    ).toEqual(expected);
    expect(
      extractWeeklyQuotaWindow('xai', {
        billing: { periodType: 'weekly', usagePercent: 25, resetAtMs },
      })
    ).toEqual(expected);
    expect(
      extractWeeklyQuotaWindow('meta', {
        data: { windows: [{ id: 'weekly', usedPercent: 25, resetAt: resetAtMs / 1000 }] },
      })
    ).toEqual(expected);
    expect(
      extractWeeklyQuotaWindow('devin', {
        windows: [{ id: 'weekly', remainingPercent: 75, resetAtMs, periodHours: 168 }],
      })
    ).toEqual(expected);
  });

  test('short windows, monthly totals and missing quotas are not weekly', () => {
    expect(extractWeeklyQuotaWindow('codex', undefined)).toBeNull();
    expect(
      extractWeeklyQuotaWindow('claude', {
        windows: [{ id: 'five-hour', usedPercent: 1, resetAtMs: now, periodHours: 5 }],
      })
    ).toBeNull();
    expect(
      extractWeeklyQuotaWindow('kimi', {
        rows: [{ used: 1, limit: 100, resetAtMs: now, periodHours: 720 }],
      })
    ).toBeNull();
    expect(
      extractWeeklyQuotaWindow('xai', { billing: { periodType: 'monthly', resetAtMs: now } })
    ).toBeNull();
  });
});

describe('severity', () => {
  const reset = local(2027, 1, 3, 12);

  test('ending before the weekly reset outranks everything but expiry', () => {
    const ending = resolve(
      'claude',
      { paidUntil: '2027-01-01', autoRenew: false },
      weeklyQuota('seven-day', reset)
    );
    expect(ending).toMatchObject({
      severity: 'cutoff-ending',
      cutsOffWeeklyWindow: true,
      isDueSoon: true,
      weeklyResetAtMs: reset,
      weeklyRemainingPercent: 63,
    });
  });

  test('renewing or unknown renewal is the softer warning', () => {
    for (const autoRenew of [true, null]) {
      expect(
        resolve('codex', { paidUntil: '2027-01-01', autoRenew }, weeklyQuota('weekly', reset))
          .severity
      ).toBe('cutoff-renewing');
    }
  });

  test('Antigravity is checked too', () => {
    const quota = {
      groups: [{ buckets: [{ resetAtMs: reset, remainingFraction: 0.5, periodHours: 168 }] }],
    };
    expect(
      resolve('antigravity', { paidUntil: '2027-01-01', autoRenew: false }, quota).severity
    ).toBe('cutoff-ending');
  });

  test('no cutoff when the reset comes first, has passed, or is unknown', () => {
    const meta = { paidUntil: '2027-01-04', autoRenew: false };
    expect(resolve('claude', meta, weeklyQuota('seven-day', reset)).severity).toBe('due-soon');
    expect(resolve('claude', meta, weeklyQuota('seven-day', now - 1)).severity).toBe('due-soon');
    expect(resolve('claude', meta).severity).toBe('due-soon');
  });

  test('expired, due soon, ok and none', () => {
    const quota = weeklyQuota('seven-day', reset);
    expect(resolve('claude', { paidUntil: '2026-12-01', autoRenew: false }, quota)).toMatchObject({
      severity: 'expired',
      cutsOffWeeklyWindow: false,
    });
    const exact = (ms: number) =>
      resolve('claude', { paidUntil: new Date(ms).toISOString() }).severity;
    expect(exact(now + 7 * DAY_MS)).toBe('due-soon');
    expect(exact(now + 7 * DAY_MS + 1000)).toBe('ok');
    expect(resolve('claude', { price: 200 }).severity).toBe('ok');
    expect(resolve('claude', { autoRenew: true }).severity).toBe('none');
  });
});

describe('formatting', () => {
  test('prices', () => {
    const format = (price: number, currency: string | null, period: 'monthly' | 'yearly') =>
      formatSubscriptionPrice(price, currency, period, 'en');
    expect(format(400, 'PLN', 'monthly')).toBe('400 PLN/mo');
    expect(format(200, 'EUR', 'monthly')).toBe('€200/mo');
    expect(format(2400, 'USD', 'yearly')).toBe('$2,400/yr');
    expect(format(19.9, 'GBP', 'monthly')).toBe('£19.90/mo');
    expect(format(20, null, 'monthly')).toBe('20/mo');
    expect(formatSubscriptionPrice(null, 'PLN', 'monthly', 'en')).toBeNull();
    expect(formatSubscriptionPrice(400, 'PLN', 'monthly', 'not a locale')).toContain('PLN/mo');
  });

  test('countdowns follow calendar days, not elapsed hours', () => {
    const late = local(2026, 12, 29, 23);
    expect(formatPaidUntilCountdown(local(2026, 12, 30, 1), late, 'en')).toBe('tomorrow');
    expect(formatPaidUntilCountdown(local(2026, 12, 29, 1), late, 'en')).toBe('today');
    expect(formatPaidUntilCountdown(local(2027, 1, 15), now, 'en')).toContain('17');
  });

  test('the year appears only when the day alone is ambiguous', () => {
    expect(formatPaidUntilDate(local(2027, 1, 15), now, 'en')).toBe('Jan 15');
    expect(formatPaidUntilDate(local(2027, 12, 15), now, 'en')).toBe('Dec 15, 2027');
  });
});

describe('summary', () => {
  test('keeps currencies apart and spreads yearly prices over twelve months', () => {
    const summary = summarizeSubscriptions(
      [
        resolve('codex', { price: 400, currency: 'PLN', paidUntil: '2027-01-15' }),
        resolve('claude', { price: 100.5, currency: 'PLN' }),
        resolve('claude', {
          price: 2400,
          currency: 'EUR',
          billingPeriod: 'yearly',
          paidUntil: '2027-01-10',
          autoRenew: false,
        }),
        resolve('claude', { price: 5 }),
        resolve('claude', null),
      ],
      now,
      'en'
    );
    expect(summary).toEqual({
      monthlyByCurrency: [
        { currency: 'EUR', amount: 200 },
        { currency: 'PLN', amount: 500.5 },
      ],
      convertedMonthlyTotal: null,
      unconvertedByCurrency: [
        { currency: 'EUR', amount: 200 },
        { currency: 'PLN', amount: 500.5 },
      ],
      nextBilling: {
        paidUntilMs: parsePaidUntilMs('2027-01-10') as number,
        autoRenew: false,
        priceLabel: '€2,400/yr',
      },
      cutoffEndingCount: 0,
    });
  });

  test('lapsed subscriptions cost nothing unless they renew; cutoffs are counted', () => {
    const lapsed = { price: 10, currency: 'USD', paidUntil: '2026-12-01' };
    const quota = weeklyQuota('seven-day', local(2027, 1, 3));
    expect(
      summarizeSubscriptions(
        [
          resolve('claude', { ...lapsed, autoRenew: false }),
          resolve('claude', { ...lapsed, autoRenew: true }),
          resolve('claude', { paidUntil: '2027-01-01', autoRenew: false }, quota),
          resolve('claude', { paidUntil: '2027-01-02', autoRenew: true }, quota),
        ],
        now
      )
    ).toMatchObject({
      monthlyByCurrency: [{ currency: 'USD', amount: 10 }],
      nextBilling: { paidUntilMs: parsePaidUntilMs('2027-01-01'), priceLabel: null },
      cutoffEndingCount: 1,
    });
    expect(summarizeSubscriptions([], now)).toEqual({
      monthlyByCurrency: [],
      convertedMonthlyTotal: null,
      unconvertedByCurrency: [],
      nextBilling: null,
      cutoffEndingCount: 0,
    });
  });

  describe('in one display currency', () => {
    const fxRates = { plnPerUsd: 4, plnPerEur: 5, source: 'revolut' as const, fetchedAt: 1 };
    const cost = (price: number, currency: string, more = {}) =>
      resolve('claude', { price, currency, ...more });
    const mixed = [
      cost(100, 'PLN'),
      cost(1200, 'EUR', { billingPeriod: 'yearly' }),
      cost(20, 'USD'),
      cost(30, 'GBP'),
    ];
    const totals = (
      list: typeof mixed,
      displayCurrency: 'PLN' | 'EUR' | 'USD',
      rates: typeof fxRates | null = fxRates
    ) => {
      const summary = summarizeSubscriptions(list, now, 'en', { displayCurrency, fxRates: rates });
      return [summary.convertedMonthlyTotal, summary.unconvertedByCurrency];
    };

    test('adds up what has a rate and keeps the rest apart', () => {
      const pounds = [{ currency: 'GBP', amount: 30 }];
      expect(totals(mixed, 'PLN')).toEqual([
        { currency: 'PLN', amount: 680, approximate: true },
        pounds,
      ]);
      expect(totals(mixed, 'EUR')).toEqual([
        { currency: 'EUR', amount: 136, approximate: true },
        pounds,
      ]);
      expect(totals(mixed, 'USD')).toEqual([
        { currency: 'USD', amount: 170, approximate: true },
        pounds,
      ]);
    });

    test('is exact while nothing had to be converted', () => {
      expect(totals([cost(100, 'PLN'), cost(50.5, 'PLN')], 'PLN')).toEqual([
        { currency: 'PLN', amount: 150.5, approximate: false },
        [],
      ]);
    });

    test('is absent without rates or without a convertible price', () => {
      const [total, rest] = totals(mixed, 'PLN', null);
      expect(total).toBeNull();
      expect(rest).toHaveLength(4);
      expect(totals([cost(30, 'GBP')], 'PLN')).toEqual([null, [{ currency: 'GBP', amount: 30 }]]);
    });

    test('the next bill is shown in it too', () => {
      const list = [cost(20, 'USD', { paidUntil: '2027-01-10' })];
      const label = (options = {}) =>
        summarizeSubscriptions(list, now, 'en', options).nextBilling?.priceLabel;
      expect(label({ displayCurrency: 'PLN', fxRates })).toBe('~80 PLN/mo');
      expect(label()).toBe('$20/mo');
    });
  });

  test('a price names what it was converted from', () => {
    const fxRates = { plnPerUsd: 4, plnPerEur: 5, source: 'revolut' as const, fetchedAt: 1 };
    const show = (currency: string | null, rates: typeof fxRates | null = fxRates) =>
      formatSubscriptionDisplayPrice(2400, currency, 'yearly', 'en', {
        displayCurrency: 'PLN',
        fxRates: rates,
      });
    expect(show('USD')).toEqual({
      label: '~9,600 PLN/yr',
      original: { label: '$2,400/yr', rate: 4 },
    });
    expect(show('PLN')).toEqual({ label: '2,400 PLN/yr', original: null });
    expect(show('GBP')).toEqual({ label: '£2,400/yr', original: null });
    expect(show(null)).toEqual({ label: '2,400/yr', original: null });
    expect(show('USD', null)).toEqual({ label: '$2,400/yr', original: null });
    expect(formatSubscriptionDisplayPrice(null, 'USD', 'monthly')).toBeNull();
  });
});

describe('edit form', () => {
  const codexAuto = resolve('codex', null, {
    subscriptionActiveUntil: '2027-01-20T10:00:00Z',
    subscriptionWillRenew: true,
    subscriptionCurrency: 'PLN',
  });
  const claudeAuto = resolve('claude', null);

  test('starts from the stored values, then the provider, then defaults', () => {
    expect(subscriptionFormValues(null, codexAuto)).toEqual({
      paidUntil: '',
      autoRenew: true,
      autoRenewChosen: false,
      price: '',
      currency: 'PLN',
      billingPeriod: 'monthly',
    });
    expect(
      subscriptionFormValues(
        { paidUntil: '2027-01-15', price: 200, currency: 'EUR', autoRenew: false },
        claudeAuto
      )
    ).toMatchObject({
      paidUntil: '2027-01-15',
      price: '200',
      currency: 'EUR',
      autoRenew: false,
      autoRenewChosen: true,
    });
  });

  test('adding only a price to Codex never stores a renewal setting', () => {
    const beforeQuota = resolve('codex', null);
    for (const automatic of [codexAuto, beforeQuota]) {
      const values = { ...subscriptionFormValues(null, automatic), price: '400' };
      const result = buildSubscriptionMeta(values, automatic, 'codex');
      expect(result).toMatchObject({ ok: true, meta: { price: 400, autoRenew: null } });
    }
    const chosen = {
      ...subscriptionFormValues(null, codexAuto),
      autoRenew: false,
      autoRenewChosen: true,
    };
    expect(buildSubscriptionMeta(chosen, codexAuto, 'codex')).toMatchObject({
      ok: true,
      meta: { autoRenew: false, paidUntil: null },
    });
  });

  test('stores the shown renewal setting for providers that report none', () => {
    const values = { ...subscriptionFormValues(null, claudeAuto), paidUntil: '2027-01-15' };
    expect(buildSubscriptionMeta(values, claudeAuto, 'claude')).toEqual({
      ok: true,
      meta: {
        paidUntil: '2027-01-15',
        price: null,
        currency: null,
        billingPeriod: null,
        autoRenew: true,
      },
    });
  });

  test('blank and zero mean no value; anything unreadable is refused', () => {
    const blank = subscriptionFormValues(null, claudeAuto);
    expect(buildSubscriptionMeta(blank, claudeAuto, 'claude')).toEqual({ ok: true, meta: null });
    expect(buildSubscriptionMeta({ ...blank, price: '0' }, claudeAuto, 'claude')).toEqual({
      ok: true,
      meta: null,
    });
    for (const [patch, invalid] of [
      [{ price: '-1' }, { paidUntil: false, price: true }],
      [{ price: 'abc' }, { paidUntil: false, price: true }],
      [{ paidUntil: '2027-02-30' }, { paidUntil: true, price: false }],
    ] as const) {
      expect(buildSubscriptionMeta({ ...blank, ...patch }, claudeAuto, 'claude')).toEqual({
        ok: false,
        invalid,
      });
    }
  });
});

describe('timeline boundary', () => {
  const start = local(2026, 12, 27);
  const end = local(2027, 1, 10);
  const lane = (patch: Partial<TimelineLane>): TimelineLane => ({
    name: 'a',
    displayName: 'a',
    provider: 'claude',
    anchorMs: local(2027, 1, 3),
    periodHours: 168,
    remaining: 63,
    limits: [],
    resetCredits: [],
    ...patch,
  });

  test('places the date and says whether it cuts the current window', () => {
    const endMs = start + (end - start) / 4;
    expect(
      projectSubscriptionBoundary(
        lane({
          subscriptionEndMs: endMs,
          subscriptionAutoRenew: false,
          subscriptionPriceLabel: '€200/mo',
        }),
        start,
        end
      )
    ).toEqual({
      leftPercent: 25,
      endMs,
      autoRenew: false,
      priceLabel: '€200/mo',
      cutsActiveWindow: true,
    });
    expect(
      projectSubscriptionBoundary(lane({ subscriptionEndMs: local(2027, 1, 5) }), start, end)
    ).toMatchObject({ cutsActiveWindow: false, autoRenew: null });
  });

  test('is absent without a date or outside the span', () => {
    for (const subscriptionEndMs of [undefined, null, start - 1, end]) {
      expect(projectSubscriptionBoundary(lane({ subscriptionEndMs }), start, end)).toBeNull();
    }
  });

  test('every Antigravity pool carries its account subscription', () => {
    const lanes = buildTimelineLanes({
      name: 'a',
      displayName: 'a',
      provider: 'antigravity',
      subscriptionEndMs: now,
      subscriptionAutoRenew: false,
      quota: {
        status: 'success',
        groups: ['one', 'two'].map((id) => ({ id, label: id, buckets: [] })),
      } as { status: string },
    });
    expect(lanes.map((entry) => entry.subscriptionEndMs)).toEqual([now, now]);
  });
});
