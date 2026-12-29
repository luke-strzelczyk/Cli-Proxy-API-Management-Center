import { beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { QuotaTimeline } from '@/features/quota/components/QuotaTimeline';
import { CodexQuotaBody } from '@/features/quota/providers/codex/CodexQuotaBody';
import { QUOTA_CLASS_KEYS, bindQuotaClasses } from '@/features/quota/types';
import { VaultHeader } from '@/features/authFiles/components/VaultHeader';
import { QuotaHeader } from '@/features/quota/components/QuotaHeader';
import { DisplayCurrencySwitch } from '@/features/subscription/DisplayCurrencySwitch';
import { PlanPricesModal } from '@/features/subscription/PlanPricesModal';
import { SubscriptionBadge } from '@/features/subscription/SubscriptionBadge';
import { SubscriptionBillingModal } from '@/features/subscription/SubscriptionBillingModal';
import { SubscriptionSummaryMeta } from '@/features/subscription/SubscriptionSummaryMeta';
import type { CodexQuotaState } from '@/types';
import type { DisplayCurrency, FxRatesSnapshot } from '@/utils/fxRates';
import {
  resolveCredentialSubscription,
  summarizeSubscriptions,
  type AuthFileSubscriptionMeta,
} from '@/utils/subscriptionBilling';
import type { PlanPriceCatalog } from '@/utils/subscriptionPlanPrices';
import { DAY_MS } from '@/utils/time/durations';

const now = new Date(2026, 11, 29, 12).getTime();
const quota = {
  status: 'success' as const,
  windows: [
    {
      id: 'seven-day',
      label: '7-day',
      usedPercent: 37,
      resetAtMs: new Date(2027, 0, 3, 12).getTime(),
      periodHours: 168,
    },
  ],
};
const resolve = (meta: AuthFileSubscriptionMeta | null, withQuota: unknown = undefined) =>
  resolveCredentialSubscription({
    file: { name: 'a.json', type: 'claude' },
    providerType: 'claude',
    meta,
    quota: withQuota,
    nowMs: now,
  });
const badge = (
  meta: AuthFileSubscriptionMeta | null,
  variant: 'prominent' | 'compact',
  withQuota?: unknown,
  onEdit: (() => void) | undefined = () => {}
) =>
  renderToStaticMarkup(
    createElement(SubscriptionBadge, { resolved: resolve(meta, withQuota), variant, onEdit, now })
  );

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

describe('SubscriptionBadge', () => {
  test('shows status, date, countdown and price', () => {
    const meta = { paidUntil: '2027-01-15', price: 400, currency: 'PLN', autoRenew: true };
    for (const variant of ['prominent', 'compact'] as const) {
      const markup = badge(meta, variant);
      for (const part of ['Renews', 'dateTime="2027-01-15"', 'Jan 15', '17', '400 PLN/mo']) {
        expect(markup).toContain(part);
      }
      expect(markup).toContain('data-severity="ok"');
    }
    expect(badge({ ...meta, autoRenew: false }, 'compact')).toContain('Ends');
    expect(badge({ paidUntil: '2027-01-15' }, 'compact')).toContain('Paid until');
  });

  test('warns in full on quota cards and briefly on auth-file cards', () => {
    const ending = { paidUntil: '2027-01-01', autoRenew: false };
    expect(badge(ending, 'prominent', quota)).toContain('Ends before weekly reset · 63% left');
    expect(badge(ending, 'compact', quota)).toContain('Ends before reset');
    const unknown = { ...quota, windows: [{ ...quota.windows[0], usedPercent: null }] };
    expect(badge(ending, 'prominent', unknown)).not.toContain('% left');
    expect(badge({ ...ending, autoRenew: true }, 'prominent', quota)).toContain(
      'Bills before weekly reset'
    );
    expect(badge({ paidUntil: '2026-12-01' }, 'prominent')).toContain('Subscription expired');
  });

  test('offers what is missing, but only when it can be edited', () => {
    expect(badge({ paidUntil: '2027-01-15' }, 'prominent')).toContain('+ Price');
    expect(badge(null, 'prominent')).toContain('+ Add subscription billing');
    expect(badge(null, 'compact')).toContain('+ Billing');
    const readOnly = (meta: AuthFileSubscriptionMeta | null) =>
      renderToStaticMarkup(
        createElement(SubscriptionBadge, { resolved: resolve(meta), variant: 'prominent', now })
      );
    expect(readOnly(null)).toBe('');
    expect(readOnly({ paidUntil: '2027-01-15' })).not.toMatch(/<button|\+ Price/);
  });
});

test('the header line lists cost per currency, the next date and cutoffs', () => {
  const summary = summarizeSubscriptions(
    [
      resolve({ paidUntil: '2027-01-01', autoRenew: false, price: 200, currency: 'EUR' }, quota),
      resolve({ price: 400, currency: 'PLN' }),
    ],
    now,
    'en'
  );
  const classes = { dot: 'dot', text: 'text', attention: 'attention' };
  const markup = renderToStaticMarkup(
    createElement(SubscriptionSummaryMeta, { summary, now, classes })
  );
  expect(markup).toContain('€200/mo + 400 PLN/mo');
  expect(markup).toContain('next end Jan 1');
  expect(markup).toContain('1 ending before weekly reset');
  const empty = summarizeSubscriptions([], now);
  expect(
    renderToStaticMarkup(createElement(SubscriptionSummaryMeta, { summary: empty, now, classes }))
  ).toBe('');
});

test('the dialog opens on the stored values and names the provider date', () => {
  const automatic = resolveCredentialSubscription({
    file: { name: 'a.json', type: 'codex' },
    providerType: 'codex',
    meta: null,
    quota: { subscriptionActiveUntil: '2027-01-20T10:00:00Z' },
    nowMs: now,
  });
  const markup = renderToStaticMarkup(
    createElement(SubscriptionBillingModal, {
      target: {
        file: { name: 'a.json', type: 'codex' },
        providerType: 'codex',
        displayName: 'j•••@e•••.com',
        meta: { price: 400, currency: 'CHF' },
        automatic,
      },
      resolvedTheme: 'light',
      now,
      onClose: () => {},
    })
  );
  for (const part of ['Subscription billing', 'j•••@e•••.com', 'Jan 20', 'value="400"', 'CHF']) {
    expect(markup).toContain(part);
  }
  expect(markup).toContain('>Clear<');
});

test('a host that shows the renewal date can hide it from the Codex body', () => {
  const codex: CodexQuotaState = {
    status: 'success',
    windows: [],
    planType: 'pro',
    subscriptionActiveUntil: new Date(Date.now() + 9 * DAY_MS).toISOString(),
  };
  const classes = bindQuotaClasses(
    Object.fromEntries(QUOTA_CLASS_KEYS.map((key) => [key, key])),
    'test-host'
  );
  const label = i18n.t('codex_quota.expires_label');
  const render = (hideSubscriptionExpiry?: boolean) =>
    renderToStaticMarkup(
      createElement(CodexQuotaBody, { quota: codex, classes, hideSubscriptionExpiry })
    );
  expect(render()).toContain(label);
  expect(render(true)).not.toContain(label);
  expect(render(true)).toContain('data-quota-plan');
});

describe('timeline marker', () => {
  const render = (meta: AuthFileSubscriptionMeta | null) =>
    renderToStaticMarkup(
      createElement(QuotaTimeline, {
        entries: [{ file: { name: 'a.json', type: 'claude' }, type: 'claude' }],
        quotaFor: () => quota,
        displayNameFor: (name: string) => name,
        subscriptionFor: () => resolve(meta, quota),
        resolvedTheme: 'light',
        now,
      })
    );

  test('describes the date, the price and the cutoff', () => {
    const markup = render({
      paidUntil: '2027-01-01',
      autoRenew: false,
      price: 200,
      currency: 'EUR',
    });
    expect(markup).toContain('Subscription ends: 01/01 23:59');
    expect(markup).toContain('€200/mo');
    expect(markup).toContain('Falls before the current window resets');
    expect(markup).toContain('subscription ends');
    expect(markup).not.toContain('subscription renews');
  });

  test('adds nothing, legend included, without a date', () => {
    expect(render(null)).not.toMatch(/subscription (ends|renews)|role="img"/i);
    expect(render({ paidUntil: '2027-01-05', autoRenew: true })).toContain('subscription renews');
  });
});

describe('plan prices', () => {
  const planPrices: PlanPriceCatalog = {
    codex: {
      updatedAt: 1,
      plans: { prolite: { price: 400, currency: 'PLN', billingPeriod: 'monthly' } },
    },
  };
  const onPlan = (plan: string | null, meta: AuthFileSubscriptionMeta | null = null) =>
    resolveCredentialSubscription({
      file: { name: 'a.json', type: 'codex', ...(plan ? { plan_type: plan } : {}) },
      providerType: 'codex',
      meta,
      quota: undefined,
      nowMs: now,
      planPrices,
    });

  test('the dialog lists every paid plan with its price and marks the ones in use', () => {
    const markup = renderToStaticMarkup(
      createElement(PlanPricesModal, {
        open: true,
        files: [],
        planPrices,
        activePlans: new Set(['codex:prolite', 'antigravity:ultra']),
        resolvedTheme: 'light',
        onClose: () => {},
      })
    );
    for (const part of ['Codex', 'Claude', 'Antigravity', 'Pro 100', 'Pro 200', 'Pro 500']) {
      expect(markup).toContain(part);
    }
    for (const part of ['Business Premium', 'Max 5x', 'Max 20x', 'Ultra Lite']) {
      expect(markup).toContain(part);
    }
    expect(markup.match(/type="number"/g)).toHaveLength(13);
    expect(markup.match(/value="400"/g)).toHaveLength(1);
    expect(markup.match(/>In use</g)).toHaveLength(2);
    expect(markup).toContain('aria-label="Price: Codex Pro 100"');
    expect(markup).not.toContain('Free');
  });

  const accountDialog = (plan: string | null, meta: AuthFileSubscriptionMeta | null = null) =>
    renderToStaticMarkup(
      createElement(SubscriptionBillingModal, {
        target: {
          file: { name: 'a.json', type: 'codex' },
          providerType: 'codex',
          displayName: 'j•••@e•••.com',
          meta,
          automatic: onPlan(plan),
        },
        resolvedTheme: 'light',
        now,
        onClose: () => {},
        onOpenPlanPrices: () => {},
      })
    );

  test('the account dialog names the plan default and leaves the price blank', () => {
    const markup = accountDialog('prolite');
    expect(markup).toContain('Plan default (Pro 100): 400 PLN/mo. Leave blank to follow it');
    expect(markup).toContain('Edit plan prices');
    expect(markup).not.toContain('value="400"');
    const overridden = accountDialog('prolite', { price: 99, currency: 'PLN' });
    expect(overridden).toContain('value="99"');
    expect(overridden).toContain('Plan default (Pro 100): 400 PLN/mo');
  });

  test('the account dialog offers to set a missing default', () => {
    expect(accountDialog('pro')).toContain('No default price for Pro 200 yet.');
    expect(accountDialog('pro')).toContain('Set plan prices');
    expect(accountDialog(null)).toContain('Set reusable defaults in');
  });

  test('the badge tooltip says when the price comes from the plan', () => {
    const render = (meta: AuthFileSubscriptionMeta | null) =>
      renderToStaticMarkup(
        createElement(SubscriptionBadge, {
          resolved: onPlan('prolite', meta),
          variant: 'compact',
          onEdit: () => {},
          now,
        })
      );
    expect(render(null)).toContain('400 PLN/mo');
    expect(render(null)).toContain('title="Edit subscription billing · Using Pro 100 plan price"');
    expect(render({ price: 99 })).toContain('title="Edit subscription billing"');
  });

  test('both page headers offer the dialog when they can open it', () => {
    const quotaHeader = (onOpenPlanPrices?: () => void) =>
      renderToStaticMarkup(
        createElement(QuotaHeader, {
          totalCount: 1,
          loadedCount: 0,
          attentionCount: 0,
          refreshing: false,
          disableControls: false,
          onRefreshAll: () => {},
          onOpenPlanPrices,
        })
      );
    const vaultHeader = (onOpenPlanPrices?: () => void) =>
      renderToStaticMarkup(
        createElement(VaultHeader, {
          totalCount: 1,
          activeCount: 1,
          problemCount: 0,
          loading: false,
          refreshing: false,
          uploading: false,
          disableControls: false,
          onUpload: () => {},
          onRefresh: () => {},
          onOpenPlanPrices,
        })
      );
    for (const header of [quotaHeader, vaultHeader]) {
      expect(header(() => {})).toContain('Plan prices');
      expect(header()).not.toContain('Plan prices');
    }
  });
});

describe('display currency', () => {
  const fxRates: FxRatesSnapshot = {
    plnPerUsd: 4.1799,
    plnPerEur: 4.4584,
    source: 'revolut',
    fetchedAt: 1,
  };
  const RATES = 'Revolut: 1 USD = 4.18 PLN · 1 EUR = 4.46 PLN';

  test('the switch marks the choice and names the rates in use', () => {
    const render = (rates: FxRatesSnapshot | null) =>
      renderToStaticMarkup(
        createElement(DisplayCurrencySwitch, { value: 'EUR', fxRates: rates, onChange: () => {} })
      );
    const markup = render(fxRates);
    expect(markup).toContain('role="group" aria-label="Display currency"');
    expect(markup.match(/<button/g)).toHaveLength(3);
    expect(markup).toMatch(/aria-pressed="true">EUR</);
    expect(markup.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(markup).toContain(`title="${RATES}"`);
    expect(render({ ...fxRates, source: 'nbp-c' })).toContain('title="NBP C: 1 USD');
    expect(render(null)).toContain('Exchange rates are not loaded');
  });

  const shownBadge = (
    currency: string,
    displayCurrency: DisplayCurrency,
    rates: FxRatesSnapshot | null = fxRates,
    onEdit: (() => void) | undefined = () => {}
  ) =>
    renderToStaticMarkup(
      createElement(SubscriptionBadge, {
        resolved: resolve({ price: 200, currency }),
        variant: 'compact',
        onEdit,
        now,
        displayCurrency,
        fxRates: rates,
      })
    );

  test('a converted badge is marked as approximate and explains itself', () => {
    const markup = shownBadge('USD', 'PLN');
    expect(markup).toContain('>~835.98 PLN/mo<');
    expect(markup).toContain('Original: $200/mo · Revolut 4.18');
    expect(shownBadge('PLN', 'USD')).toContain('Original: 200 PLN/mo · Revolut 0.2392');
  });

  test('a badge in its own currency, without rates or without a rate is left alone', () => {
    expect(shownBadge('PLN', 'PLN')).toContain('>200 PLN/mo<');
    expect(shownBadge('USD', 'PLN', null)).toContain('>$200/mo<');
    expect(shownBadge('GBP', 'PLN')).toContain('>£200/mo<');
    for (const markup of [shownBadge('USD', 'PLN', null), shownBadge('GBP', 'PLN')]) {
      expect(markup).not.toMatch(/~|Original|NaN/);
    }
  });

  test('a read-only badge explains its price too', () => {
    const markup = renderToStaticMarkup(
      createElement(SubscriptionBadge, {
        resolved: resolve({ price: 200, currency: 'USD' }),
        variant: 'compact',
        now,
        displayCurrency: 'PLN',
        fxRates,
      })
    );
    expect(markup).toContain('title="Original: $200/mo · Revolut 4.18"');
  });

  test('the header shows one total and breaks it down in the tooltip', () => {
    const classes = { dot: 'dot', text: 'text', attention: 'attention' };
    const render = (list: AuthFileSubscriptionMeta[], rates: FxRatesSnapshot | null = fxRates) =>
      renderToStaticMarkup(
        createElement(SubscriptionSummaryMeta, {
          summary: summarizeSubscriptions(
            list.map((meta) => resolve(meta)),
            now,
            'en',
            { displayCurrency: 'PLN', fxRates: rates }
          ),
          now,
          fxRates: rates,
          classes,
        })
      );
    const pln = { price: 100, currency: 'PLN' };
    const usd = { price: 200, currency: 'USD' };
    const gbp = { price: 30, currency: 'GBP' };
    const converted = render([pln, usd, gbp]);
    expect(converted).toContain('>~935.98 PLN/mo + £30/mo<');
    expect(converted).toContain('Original: £30/mo + 100 PLN/mo + $200/mo');
    expect(converted).toContain(RATES);
    expect(render([pln])).toContain('>100 PLN/mo<');
    expect(render([pln])).not.toMatch(/Original|Revolut/);
    expect(render([pln, usd], null)).toContain('>100 PLN/mo + $200/mo<');
  });

  test('the timeline marker shows the converted price and the original', () => {
    const markup = renderToStaticMarkup(
      createElement(QuotaTimeline, {
        entries: [{ file: { name: 'a.json', type: 'claude' }, type: 'claude' }],
        quotaFor: () => quota,
        displayNameFor: (name: string) => name,
        subscriptionFor: () =>
          resolve({ paidUntil: '2027-01-01', price: 200, currency: 'USD' }, quota),
        displayCurrency: 'PLN',
        fxRates,
        resolvedTheme: 'light',
        now,
      })
    );
    expect(markup).toContain('~835.98 PLN/mo · Original: $200/mo · Revolut 4.18');
  });

  test('pounds are no longer offered but stay selected where they are stored', () => {
    const render = (currency: string) =>
      renderToStaticMarkup(
        createElement(PlanPricesModal, {
          open: true,
          files: [],
          planPrices: {
            codex: {
              updatedAt: 1,
              plans: { pro: { price: 5, currency, billingPeriod: 'monthly' } },
            },
          },
          activePlans: new Set<string>(),
          resolvedTheme: 'light',
          onClose: () => {},
        })
      );
    expect(render('GBP')).toContain('GBP');
    expect(render('PLN')).not.toContain('GBP');
    expect(render('PLN')).toContain('Fetch official prices');
  });
});
