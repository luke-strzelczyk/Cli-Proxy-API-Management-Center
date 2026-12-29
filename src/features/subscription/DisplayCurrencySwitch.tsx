import { useTranslation } from 'react-i18next';
import { DISPLAY_CURRENCIES, type DisplayCurrency, type FxRatesSnapshot } from '@/utils/fxRates';
import { describeFxRates } from './fxText';
import styles from './DisplayCurrencySwitch.module.scss';

export interface DisplayCurrencySwitchProps {
  value: DisplayCurrency;
  fxRates: FxRatesSnapshot | null;
  onChange: (currency: DisplayCurrency) => void;
}

/** The currency every price is shown in. Hovering names the exchange rates in use. */
export function DisplayCurrencySwitch({ value, fxRates, onChange }: DisplayCurrencySwitchProps) {
  const { t, i18n } = useTranslation();
  return (
    <div
      className={styles.switch}
      role="group"
      aria-label={t('subscription_billing.display_currency')}
      title={
        fxRates
          ? describeFxRates(t, fxRates, i18n.resolvedLanguage)
          : t('subscription_billing.fx_missing')
      }
    >
      {DISPLAY_CURRENCIES.map((currency) => (
        <button
          key={currency}
          type="button"
          className={styles.option}
          aria-pressed={currency === value}
          onClick={() => onChange(currency)}
        >
          {currency}
        </button>
      ))}
    </div>
  );
}
