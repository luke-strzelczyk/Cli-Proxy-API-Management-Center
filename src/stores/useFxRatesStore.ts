/**
 * The currency prices are shown in, and the exchange rates to show them with. Both are browser
 * preferences and public data: nothing here belongs to an account or a server.
 */

import { create } from 'zustand';
import { apiClient } from '@/services/api/client';
import {
  fetchLiveFxRates,
  isDisplayCurrency,
  parseFxRatesSnapshot,
  type DisplayCurrency,
  type FxRatesSnapshot,
} from '@/utils/fxRates';
import { getErrorMessage } from '@/utils/helpers';
import { HOUR_MS } from '@/utils/time/durations';

export const DISPLAY_CURRENCY_STORAGE_KEY = 'lgb_display_currency_v1';
export const FX_RATES_STORAGE_KEY = 'lgb_fx_rates_v1';
export const FX_RATES_TTL_MS = 6 * HOUR_MS;

interface FxRatesState {
  displayCurrency: DisplayCurrency;
  /** The last rates that loaded, also once they are due for a refresh. */
  rates: FxRatesSnapshot | null;
  loading: boolean;
  error: string | null;
  setDisplayCurrency: (currency: DisplayCurrency) => void;
  /** Load rates when there are none or they are old. Never rejects: see `error`. */
  ensureRates: (options?: { force?: boolean }) => Promise<void>;
}

/** Unavailable or damaged storage reads as empty: it only costs a request. */
const readStorage = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore
  }
};

const readDisplayCurrency = (): DisplayCurrency => {
  const stored = readStorage(DISPLAY_CURRENCY_STORAGE_KEY);
  return isDisplayCurrency(stored) ? stored : 'PLN';
};

const readRates = (): FxRatesSnapshot | null => {
  try {
    return parseFxRatesSnapshot(JSON.parse(readStorage(FX_RATES_STORAGE_KEY) ?? 'null'));
  } catch {
    return null;
  }
};

/** Rates from the future come from a clock that was wrong, so they are not trusted to expire. */
const isFresh = (rates: FxRatesSnapshot | null): boolean => {
  const age = rates ? Date.now() - rates.fetchedAt : -1;
  return age >= 0 && age < FX_RATES_TTL_MS;
};

export const useFxRatesStore = create<FxRatesState>((set, get) => {
  let inFlight: { revision: number; promise: Promise<void> } | null = null;

  const load = async (revision: number) => {
    const isCurrent = () => revision === apiClient.getConnectionRevision();
    set({ loading: true, error: null });
    try {
      const rates = await fetchLiveFxRates();
      if (!isCurrent()) return;
      set({ rates });
      writeStorage(FX_RATES_STORAGE_KEY, JSON.stringify(rates));
    } catch (error: unknown) {
      if (isCurrent()) set({ error: getErrorMessage(error, 'Exchange rates unavailable') });
    } finally {
      // A newer connection may have started its own request by now.
      if (inFlight?.revision === revision) {
        inFlight = null;
        set({ loading: false });
      }
    }
  };

  return {
    displayCurrency: readDisplayCurrency(),
    rates: readRates(),
    loading: false,
    error: null,

    setDisplayCurrency: (displayCurrency) => {
      set({ displayCurrency });
      writeStorage(DISPLAY_CURRENCY_STORAGE_KEY, displayCurrency);
    },

    ensureRates: (options) => {
      const revision = apiClient.getConnectionRevision();
      if (inFlight?.revision === revision) return inFlight.promise;
      if (!options?.force && isFresh(get().rates)) return Promise.resolve();
      // Registered before the request starts, so `load` always finds itself in flight.
      const entry = { revision, promise: Promise.resolve() };
      inFlight = entry;
      entry.promise = load(revision);
      return entry.promise;
    },
  };
});
