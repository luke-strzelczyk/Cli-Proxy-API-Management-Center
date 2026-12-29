/**
 * Edit what the provider does not report: paid-until date, renewal, price. The values are written
 * to the credential's own auth file, so they follow it to every browser.
 */

import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { getTypeLabel } from '@/features/authFiles/constants';
import { ProviderMark } from '@/features/authFiles/components/ProviderMark';
import { useNotificationStore, useSubscriptionBillingStore } from '@/stores';
import type { ResolvedTheme } from '@/types';
import { getErrorMessage } from '@/utils/helpers';
import {
  SUBSCRIPTION_CURRENCIES,
  buildSubscriptionMeta,
  formatPaidUntilDate,
  formatSubscriptionPrice,
  subscriptionFormValues,
  type AuthFileSubscriptionMeta,
  type SubscriptionFormValues,
} from '@/utils/subscriptionBilling';
import type { SubscriptionEditTarget } from './useSubscriptionBilling';
import { Segmented } from './Segmented';
import styles from './SubscriptionBillingModal.module.scss';

export interface SubscriptionBillingModalProps {
  /** The credential being edited; null closes the dialog. */
  target: SubscriptionEditTarget | null;
  resolvedTheme: ResolvedTheme;
  now: number;
  onClose: () => void;
  /** Called after `onClose`, so the two dialogs are never open together. */
  onOpenPlanPrices?: () => void;
}

const NO_ERRORS = { paidUntil: false, price: false };

/** Mounted for as long as the page is, so closing animates and returns focus to the trigger. */
export function SubscriptionBillingModal({
  target,
  resolvedTheme,
  now,
  onClose,
  onOpenPlanPrices,
}: SubscriptionBillingModalProps) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const saveForFile = useSubscriptionBillingStore((state) => state.saveForFile);
  const dateRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  // `shown` outlives `target` while the dialog fades out.
  const [shown, setShown] = useState(target);
  const [values, setValues] = useState<SubscriptionFormValues | null>(() =>
    target ? subscriptionFormValues(target.meta, target.automatic) : null
  );
  const [errors, setErrors] = useState(NO_ERRORS);
  const [saving, setSaving] = useState<'save' | 'clear' | null>(null);
  if (target && target !== shown) {
    setShown(target);
    setValues(subscriptionFormValues(target.meta, target.automatic));
    setErrors(NO_ERRORS);
  }

  if (!shown || !values) return null;

  const busy = saving !== null;
  const { automatic } = shown;
  const update = (patch: Partial<SubscriptionFormValues>) => {
    setValues({ ...values, ...patch });
    setErrors(NO_ERRORS);
  };

  const store = async (meta: AuthFileSubscriptionMeta | null, action: 'save' | 'clear') => {
    setSaving(action);
    try {
      await saveForFile(shown.file, meta);
      showNotification(
        t(meta ? 'subscription_billing.save_success' : 'subscription_billing.clear_success'),
        'success'
      );
      onClose();
    } catch (error: unknown) {
      showNotification(
        t('subscription_billing.save_failed', {
          message: getErrorMessage(error, t('common.unknown_error')),
        }),
        'error'
      );
    } finally {
      setSaving(null);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // A half-typed date or a letter in the price reads as blank; only the input knows it is wrong.
    const unreadable = {
      paidUntil: dateRef.current?.validity.badInput === true,
      price: priceRef.current?.validity.badInput === true,
    };
    const result = buildSubscriptionMeta(values, automatic, shown.providerType);
    if (!result.ok || unreadable.paidUntil || unreadable.price) {
      const invalid = result.ok ? NO_ERRORS : result.invalid;
      setErrors({
        paidUntil: invalid.paidUntil || unreadable.paidUntil,
        price: invalid.price || unreadable.price,
      });
      return;
    }
    // Nothing entered and nothing stored: there is nothing to write.
    if (!result.meta && !shown.meta) onClose();
    else void store(result.meta, 'save');
  };

  const plan = automatic.detectedPlan && t(automatic.detectedPlan.labelKey);
  const { planPrice } = automatic;
  const [priceHint, planPricesLink] = planPrice
    ? [
        t('subscription_billing.plan_default_hint', {
          plan,
          price: formatSubscriptionPrice(
            planPrice.price,
            planPrice.currency,
            planPrice.billingPeriod,
            i18n.resolvedLanguage
          ),
        }),
        t('subscription_billing.plan_prices_edit'),
      ]
    : plan
      ? [
          t('subscription_billing.plan_default_missing', { plan }),
          t('subscription_billing.plan_prices_set'),
        ]
      : [t('subscription_billing.plan_default_unknown'), t('subscription_billing.plan_prices')];

  const currencies: string[] = [...SUBSCRIPTION_CURRENCIES];
  if (!currencies.includes(values.currency)) currencies.push(values.currency);

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      width={460}
      title={t('subscription_billing.title')}
      closeDisabled={busy}
      footer={
        <>
          {shown.meta && (
            <Button
              type="button"
              variant="ghost"
              className={styles.clear}
              onClick={() => void store(null, 'clear')}
              disabled={busy}
              loading={saving === 'clear'}
            >
              {t('subscription_billing.clear')}
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={`${id}-form`} disabled={busy} loading={saving === 'save'}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className={styles.form} onSubmit={handleSubmit} noValidate>
        <p className={styles.account}>
          <ProviderMark
            provider={shown.providerType}
            label={getTypeLabel(t, shown.providerType)}
            resolvedTheme={resolvedTheme}
            size={18}
          />
          <span className={styles.accountName}>{shown.displayName}</span>
          {plan && <span className={styles.plan}>{plan}</span>}
        </p>

        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-date`}>
            {t('subscription_billing.field_paid_until')}
          </label>
          <input
            ref={dateRef}
            id={`${id}-date`}
            className="input"
            type="date"
            value={values.paidUntil}
            onChange={(event) => update({ paidUntil: event.target.value })}
            disabled={busy}
            aria-invalid={errors.paidUntil}
            aria-describedby={`${id}-date-hint`}
          />
          <p
            id={`${id}-date-hint`}
            className={errors.paidUntil ? styles.error : styles.hint}
            role={errors.paidUntil ? 'alert' : undefined}
          >
            {errors.paidUntil
              ? t('subscription_billing.error_date')
              : automatic.paidUntilMs !== null
                ? t('subscription_billing.paid_until_auto', {
                    date: formatPaidUntilDate(automatic.paidUntilMs, now, i18n.resolvedLanguage),
                  })
                : t('subscription_billing.paid_until_hint')}
          </p>
        </div>

        <div className={styles.field}>
          <span className={styles.label} id={`${id}-renewal`}>
            {t('subscription_billing.field_renewal')}
          </span>
          <Segmented
            labelledBy={`${id}-renewal`}
            value={values.autoRenew}
            options={[
              { value: true, label: t('subscription_billing.renewal_auto') },
              { value: false, label: t('subscription_billing.renewal_ends') },
            ]}
            disabled={busy}
            onChange={(autoRenew) => update({ autoRenew, autoRenewChosen: true })}
          />
          <p className={styles.hint}>{t('subscription_billing.renewal_note')}</p>
        </div>

        <div className={styles.pair}>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${id}-price`}>
              {t('subscription_billing.field_price')}
            </label>
            <input
              ref={priceRef}
              id={`${id}-price`}
              className="input"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              value={values.price}
              onChange={(event) => update({ price: event.target.value })}
              disabled={busy}
              aria-invalid={errors.price}
              aria-describedby={
                [errors.price && `${id}-price-error`, onOpenPlanPrices && `${id}-price-hint`]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${id}-currency`}>
              {t('subscription_billing.field_currency')}
            </label>
            <Select
              id={`${id}-currency`}
              value={values.currency}
              options={currencies.map((code) => ({ value: code, label: code }))}
              onChange={(currency) => update({ currency })}
              disabled={busy}
            />
          </div>
          {errors.price && (
            <p id={`${id}-price-error`} className={styles.error} role="alert">
              {t('subscription_billing.error_price')}
            </p>
          )}
          {onOpenPlanPrices && (
            <p id={`${id}-price-hint`} className={styles.hint}>
              {priceHint}{' '}
              <button
                type="button"
                className={styles.inlineLink}
                onClick={() => {
                  onClose();
                  onOpenPlanPrices();
                }}
                disabled={busy}
              >
                {planPricesLink}
              </button>
            </p>
          )}
        </div>

        <div className={styles.field}>
          <span className={styles.label} id={`${id}-cycle`}>
            {t('subscription_billing.field_cycle')}
          </span>
          <Segmented
            labelledBy={`${id}-cycle`}
            value={values.billingPeriod}
            options={[
              { value: 'monthly', label: t('subscription_billing.cycle_monthly') },
              { value: 'yearly', label: t('subscription_billing.cycle_yearly') },
            ]}
            disabled={busy}
            onChange={(billingPeriod) => update({ billingPeriod })}
          />
        </div>
      </form>
    </Modal>
  );
}
