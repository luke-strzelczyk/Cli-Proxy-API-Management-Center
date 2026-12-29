import { useTranslation } from 'react-i18next';
import type { FxRatesSnapshot } from '@/utils/fxRates';
import {
  formatPaidUntilDate,
  formatSubscriptionPrice,
  type SubscriptionSummary,
} from '@/utils/subscriptionBilling';
import { describeFxRates } from './fxText';

export interface SubscriptionSummaryMetaProps {
  summary: SubscriptionSummary;
  now: number;
  /** The rates `summary` was converted with. */
  fxRates?: FxRatesSnapshot | null;
  /** The page header owns the look of its telemetry line. */
  classes: { dot: string; text: string; attention: string };
}

/** Monthly cost, the next billing or end date, and how many stop too early, for a header line. */
export function SubscriptionSummaryMeta({
  summary,
  now,
  fxRates,
  classes,
}: SubscriptionSummaryMetaProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const { convertedMonthlyTotal, nextBilling, cutoffEndingCount } = summary;
  const costs = (rows: SubscriptionSummary['monthlyByCurrency']) =>
    rows.map(({ currency, amount }) =>
      formatSubscriptionPrice(amount, currency, 'monthly', locale)
    );

  const items: { key: string; text: string; title?: string; className: string }[] = [];
  if (summary.monthlyByCurrency.length > 0) {
    const approximate = convertedMonthlyTotal?.approximate === true;
    const total = convertedMonthlyTotal ? costs([convertedMonthlyTotal]) : [];
    items.push({
      key: 'cost',
      text: [
        ...total.map((text) => (approximate ? `~${text}` : text)),
        ...costs(summary.unconvertedByCurrency),
      ].join(' + '),
      title: [
        t('subscription_billing.summary_cost_hint'),
        approximate &&
          t('subscription_billing.price_original', {
            price: costs(summary.monthlyByCurrency).join(' + '),
          }),
        approximate && fxRates && describeFxRates(t, fxRates, locale),
      ]
        .filter(Boolean)
        .join('\n'),
      className: classes.text,
    });
  }
  if (nextBilling) {
    items.push({
      key: 'next',
      text: t(
        nextBilling.autoRenew === false
          ? 'subscription_billing.summary_next_end'
          : 'subscription_billing.summary_next_bill',
        { date: formatPaidUntilDate(nextBilling.paidUntilMs, now, locale) }
      ),
      title: nextBilling.priceLabel ?? undefined,
      className: classes.text,
    });
  }
  if (cutoffEndingCount > 0) {
    items.push({
      key: 'cutoff',
      text: t('subscription_billing.summary_cutoff', { total: cutoffEndingCount }),
      className: classes.attention,
    });
  }

  return items.map((item) => (
    <span key={item.key} style={{ display: 'contents' }}>
      <span className={classes.dot} aria-hidden="true">
        ·
      </span>
      <span className={item.className} title={item.title}>
        {item.text}
      </span>
    </span>
  ));
}
