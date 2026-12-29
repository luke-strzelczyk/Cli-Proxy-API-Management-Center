/**
 * When a subscription is paid until, what it costs, and a warning when it stops before the weekly
 * limit resets. `prominent` is the strip on quota cards, `compact` the line on auth-file cards.
 */

import { useTranslation } from 'react-i18next';
import { IconAlertTriangle, IconPencil } from '@/components/ui/icons';
import type { DisplayCurrency, FxRatesSnapshot } from '@/utils/fxRates';
import {
  formatPaidUntilCountdown,
  formatPaidUntilDate,
  formatSubscriptionDisplayPrice,
  type ResolvedSubscriptionBilling,
} from '@/utils/subscriptionBilling';
import { describeOriginalPrice } from './fxText';
import styles from './SubscriptionBadge.module.scss';

export interface SubscriptionBadgeProps {
  resolved: ResolvedSubscriptionBilling;
  variant: 'prominent' | 'compact';
  onEdit?: () => void;
  disabled?: boolean;
  now: number;
  /** Convert the price; without these it is shown as entered. */
  displayCurrency?: DisplayCurrency;
  fxRates?: FxRatesSnapshot | null;
}

const statusKey = (resolved: ResolvedSubscriptionBilling): string => {
  if (resolved.isExpired) return 'badge_expired';
  if (resolved.autoRenew === null) return 'badge_paid_until';
  return resolved.autoRenew ? 'badge_renews' : 'badge_ends';
};

export function SubscriptionBadge({
  resolved,
  variant,
  onEdit,
  disabled = false,
  now,
  displayCurrency,
  fxRates,
}: SubscriptionBadgeProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const compact = variant === 'compact';
  const { paidUntilMs, severity } = resolved;

  if (!resolved.hasAnyData) {
    if (!onEdit) return null;
    return (
      <button
        type="button"
        className={compact ? styles.addCompact : styles.add}
        onClick={onEdit}
        disabled={disabled}
        aria-haspopup="dialog"
        title={t('subscription_billing.edit')}
      >
        {t(compact ? 'subscription_billing.add_compact' : 'subscription_billing.add')}
      </button>
    );
  }

  const price = formatSubscriptionDisplayPrice(
    resolved.price,
    resolved.currency,
    resolved.billingPeriod,
    locale,
    { displayCurrency, fxRates }
  );
  const originalPrice = describeOriginalPrice(t, price, fxRates, locale);

  const title = [
    t('subscription_billing.edit'),
    resolved.priceSource === 'plan' &&
      resolved.detectedPlan &&
      t('subscription_billing.plan_price_used', { plan: t(resolved.detectedPlan.labelKey) }),
    originalPrice,
  ]
    .filter(Boolean)
    .join(' · ');

  const alert = (() => {
    if (severity === 'cutoff-ending') {
      if (compact) return t('subscription_billing.compact_ending');
      return resolved.weeklyRemainingPercent === null
        ? t('subscription_billing.alert_ending')
        : t('subscription_billing.alert_ending_left', {
            percent: Math.round(resolved.weeklyRemainingPercent),
          });
    }
    if (severity === 'cutoff-renewing') {
      return t(
        compact ? 'subscription_billing.compact_renewing' : 'subscription_billing.alert_renewing'
      );
    }
    // The compact line already leads with "Expired".
    return severity === 'expired' && !compact ? t('subscription_billing.alert_expired') : null;
  })();

  const content = (
    <>
      <span className={styles.line}>
        <span className={styles.when}>
          {paidUntilMs === null ? (
            <span className={styles.cue}>{t('subscription_billing.add_date')}</span>
          ) : (
            <>
              <span className={styles.status}>
                {t(`subscription_billing.${statusKey(resolved)}`)}
              </span>
              <time className={styles.date} dateTime={resolved.paidUntilDate ?? undefined}>
                {formatPaidUntilDate(paidUntilMs, now, locale)}
              </time>
              <span className={styles.relative}>
                {formatPaidUntilCountdown(paidUntilMs, now, locale)}
              </span>
            </>
          )}
        </span>
        <span className={styles.cost}>
          {onEdit && !compact && (
            <IconPencil size={12} className={styles.pencil} aria-hidden="true" />
          )}
          {price ? (
            <span className={styles.price}>{price.label}</span>
          ) : (
            onEdit && <span className={styles.cue}>{t('subscription_billing.add_price')}</span>
          )}
        </span>
      </span>
      {alert && (
        <span className={styles.alert}>
          <IconAlertTriangle size={12} aria-hidden="true" />
          <span>{alert}</span>
        </span>
      )}
    </>
  );

  const className = compact ? styles.compact : styles.prominent;
  return onEdit ? (
    <button
      type="button"
      className={className}
      data-severity={severity}
      onClick={onEdit}
      disabled={disabled}
      aria-haspopup="dialog"
      title={title}
    >
      {content}
    </button>
  ) : (
    <div className={className} data-severity={severity} title={originalPrice ?? undefined}>
      {content}
    </div>
  );
}
