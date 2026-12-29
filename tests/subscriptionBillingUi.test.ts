import { beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { QuotaTimeline } from '@/features/quota/components/QuotaTimeline';
import { CodexQuotaBody } from '@/features/quota/providers/codex/CodexQuotaBody';
import { QUOTA_CLASS_KEYS, bindQuotaClasses } from '@/features/quota/types';
import { SubscriptionBadge } from '@/features/subscription/SubscriptionBadge';
import { SubscriptionBillingModal } from '@/features/subscription/SubscriptionBillingModal';
import { SubscriptionSummaryMeta } from '@/features/subscription/SubscriptionSummaryMeta';
import type { CodexQuotaState } from '@/types';
import {
  resolveCredentialSubscription,
  summarizeSubscriptions,
  type AuthFileSubscriptionMeta,
} from '@/utils/subscriptionBilling';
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
