import { useTranslation } from 'react-i18next';
import {
  formatPaidUntilDate,
  formatSubscriptionPrice,
  type SubscriptionSummary,
} from '@/utils/subscriptionBilling';

export interface SubscriptionSummaryMetaProps {
  summary: SubscriptionSummary;
  now: number;
  /** The page header owns the look of its telemetry line. */
  classes: { dot: string; text: string; attention: string };
}

/** Monthly cost, the next billing or end date, and how many stop too early, for a header line. */
export function SubscriptionSummaryMeta({ summary, now, classes }: SubscriptionSummaryMetaProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const { monthlyByCurrency, nextBilling, cutoffEndingCount } = summary;

  const items: { key: string; text: string; title?: string; className: string }[] = [];
  if (monthlyByCurrency.length > 0) {
    items.push({
      key: 'cost',
      text: monthlyByCurrency
        .map(({ currency, amount }) => formatSubscriptionPrice(amount, currency, 'monthly', locale))
        .join(' + '),
      title: t('subscription_billing.summary_cost_hint'),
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
