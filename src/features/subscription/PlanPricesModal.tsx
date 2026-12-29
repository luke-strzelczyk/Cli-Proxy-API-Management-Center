/**
 * Default price of every paid plan. Accounts follow the price of the plan they are on, so a plan
 * change updates their cost without editing the account.
 */

import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { ProviderMark } from '@/features/authFiles/components/ProviderMark';
import { getTypeLabel } from '@/features/authFiles/constants';
import { useNotificationStore, useSubscriptionBillingStore } from '@/stores';
import type { AuthFileItem, ResolvedTheme } from '@/types';
import { getErrorMessage } from '@/utils/helpers';
import {
  PAID_PLANS,
  PLAN_PRICE_PROVIDERS,
  applyPlanPriceEdits,
  planId,
  planPriceRow,
  type PlanPriceCatalog,
  type PlanPriceRow,
} from '@/utils/subscriptionPlanPrices';
import { SUBSCRIPTION_CURRENCIES } from '@/utils/subscriptionPrice';
import { Segmented } from './Segmented';
import styles from './PlanPricesModal.module.scss';

export interface PlanPricesModalProps {
  open: boolean;
  /** Every credential: the prices are written to the auth files of each provider. */
  files: readonly AuthFileItem[];
  planPrices: PlanPriceCatalog;
  /** Plans at least one credential is on, as `planId`. */
  activePlans: ReadonlySet<string>;
  resolvedTheme: ResolvedTheme;
  onClose: () => void;
}

const NO_EDITS: Record<string, PlanPriceRow> = {};
const NO_ERRORS: ReadonlySet<string> = new Set();

/** Mounted for as long as the page is, so closing animates and returns focus to the trigger. */
export function PlanPricesModal({
  open,
  files,
  planPrices,
  activePlans,
  resolvedTheme,
  onClose,
}: PlanPricesModalProps) {
  const { t } = useTranslation();
  const id = useId();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const savePlanPrices = useSubscriptionBillingStore((state) => state.savePlanPrices);

  // Only edited rows are held here; the others show the catalog as it is now.
  const [edits, setEdits] = useState(NO_EDITS);
  const [errors, setErrors] = useState(NO_ERRORS);
  const [saving, setSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setEdits(NO_EDITS);
      setErrors(NO_ERRORS);
    }
  }

  const update = (rowId: string, row: PlanPriceRow) => {
    setEdits((current) => ({ ...current, [rowId]: row }));
    setErrors(NO_ERRORS);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const { elements } = event.currentTarget;
    const result = applyPlanPriceEdits(planPrices, edits);
    const invalid = new Set(result.ok ? [] : result.invalid);
    // A letter in the price reads as blank; only the input knows it is wrong.
    const inputs = [...elements].filter((element) => element instanceof HTMLInputElement);
    inputs.forEach((input) => input.validity.badInput && invalid.add(input.name));
    if (!result.ok || invalid.size > 0) {
      setErrors(invalid);
      inputs.find((input) => invalid.has(input.name))?.focus();
      return;
    }

    setSaving(true);
    try {
      await savePlanPrices(result.catalog, files);
      showNotification(t('subscription_billing.plan_prices_saved'), 'success');
      onClose();
    } catch (error: unknown) {
      showNotification(
        t('subscription_billing.plan_prices_save_failed', {
          message: getErrorMessage(error, t('common.unknown_error')),
        }),
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      title={t('subscription_billing.plan_prices')}
      closeDisabled={saving}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={`${id}-form`} loading={saving}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        id={`${id}-form`}
        className={styles.form}
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <p className={styles.intro}>{t('subscription_billing.plan_prices_intro')}</p>

        {PLAN_PRICE_PROVIDERS.map((provider) => {
          const providerLabel = getTypeLabel(t, provider);
          return (
            <section
              key={provider}
              className={styles.provider}
              aria-labelledby={`${id}-${provider}`}
            >
              <h3 className={styles.heading} id={`${id}-${provider}`}>
                <ProviderMark
                  provider={provider}
                  label={providerLabel}
                  resolvedTheme={resolvedTheme}
                  size={18}
                />
                {providerLabel}
              </h3>
              <ul className={styles.plans}>
                {PAID_PLANS[provider].map(({ planKey, labelKey }) => {
                  const rowId = planId(provider, planKey);
                  const row = edits[rowId] ?? planPriceRow(planPrices, provider, planKey);
                  const invalid = errors.has(rowId);
                  const errorId = `${id}-${rowId}-error`;
                  const planLabel = t(labelKey);
                  const fieldLabel = (key: string) =>
                    `${t(`subscription_billing.${key}`)}: ${providerLabel} ${planLabel}`;
                  const currencies: string[] = [...SUBSCRIPTION_CURRENCIES];
                  if (!currencies.includes(row.currency)) currencies.push(row.currency);
                  return (
                    <li key={planKey} className={styles.row}>
                      <span className={styles.plan}>
                        {planLabel}
                        {activePlans.has(rowId) && (
                          <span className={styles.inUse}>
                            {t('subscription_billing.plan_in_use')}
                          </span>
                        )}
                      </span>
                      <input
                        className={`input ${styles.price}`}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        name={rowId}
                        value={row.price}
                        onChange={(event) => update(rowId, { ...row, price: event.target.value })}
                        disabled={saving}
                        aria-label={fieldLabel('field_price')}
                        aria-invalid={invalid}
                        aria-describedby={invalid ? errorId : undefined}
                      />
                      <Select
                        value={row.currency}
                        options={currencies.map((code) => ({ value: code, label: code }))}
                        onChange={(currency) => update(rowId, { ...row, currency })}
                        disabled={saving}
                        ariaLabel={fieldLabel('field_currency')}
                      />
                      <Segmented
                        ariaLabel={fieldLabel('field_cycle')}
                        value={row.billingPeriod}
                        options={[
                          { value: 'monthly', label: t('subscription_billing.cycle_monthly') },
                          { value: 'yearly', label: t('subscription_billing.cycle_yearly') },
                        ]}
                        disabled={saving}
                        onChange={(billingPeriod) => update(rowId, { ...row, billingPeriod })}
                      />
                      {invalid && (
                        <p id={errorId} className={styles.error} role="alert">
                          {t('subscription_billing.error_price')}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </form>
    </Modal>
  );
}
