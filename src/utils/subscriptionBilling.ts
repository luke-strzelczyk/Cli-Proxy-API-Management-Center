/**
 * What a credential's subscription costs, how long it is paid for, and whether it stops before the
 * weekly limit comes back.
 *
 * Sources: values the operator typed, stored in the auth file as `lgb_subscription`; what the
 * provider reports (only Codex reports a date); and the default price of the credential's plan
 * (utils/subscriptionPlanPrices). A typed value always wins, field by field.
 *
 * Pure and clock-free: `nowMs` is passed in. "Paid until 2027-01-15" covers all of 15 January, local
 * time, and countdowns are in calendar days, so they never depend on the hour of the day.
 */

import type { AuthFileItem, CodexQuotaState } from '@/types';
import { convertCurrency, type DisplayCurrency, type FxRatesSnapshot } from '@/utils/fxRates';
import { isRecord } from '@/utils/helpers';
import { parseIsoToMs, resolveResetMs } from '@/utils/quota/resetInstants';
import { resolveCodexSubscriptionActiveUntil } from '@/utils/quota/resolvers';
import {
  resolveCredentialPlan,
  type DetectedPlan,
  type PlanPriceCatalog,
  type PlanPriceEntry,
} from '@/utils/subscriptionPlanPrices';
import {
  SUBSCRIPTION_CURRENCIES,
  parseBillingPeriod,
  parseCurrencyCode,
  parsePrice,
  parsePriceInput,
  type SubscriptionBillingPeriod,
} from '@/utils/subscriptionPrice';
import { DAY_MS } from '@/utils/time/durations';

export { SUBSCRIPTION_CURRENCIES, parseBillingPeriod, parseCurrencyCode };
export type { SubscriptionBillingPeriod };

export type AuthFileSubscriptionMeta = {
  paidUntil?: string | null;
  price?: number | null;
  currency?: string | null;
  billingPeriod?: SubscriptionBillingPeriod | null;
  autoRenew?: boolean | null;
};

export type SubscriptionSeverity =
  'expired' | 'cutoff-ending' | 'cutoff-renewing' | 'due-soon' | 'ok' | 'none';

export interface ResolvedSubscriptionBilling {
  paidUntilMs: number | null;
  /** Local calendar day, `YYYY-MM-DD`. */
  paidUntilDate: string | null;
  paidUntilSource: 'manual' | 'api' | null;
  price: number | null;
  /** Typed on the credential, or the default price of its plan. */
  priceSource: 'manual' | 'plan' | null;
  currency: string | null;
  billingPeriod: SubscriptionBillingPeriod;
  /** The plan's default price, also while a typed price overrides it. */
  planPrice: PlanPriceEntry | null;
  detectedPlan: DetectedPlan | null;
  autoRenew: boolean | null;
  /** A date or a price is known, so there is something to show. */
  hasAnyData: boolean;
  hasManualData: boolean;
  /** Calendar days: 0 today, 1 tomorrow, negative once past. */
  daysRemaining: number | null;
  isExpired: boolean;
  isDueSoon: boolean;
  weeklyResetAtMs: number | null;
  weeklyRemainingPercent: number | null;
  cutsOffWeeklyWindow: boolean;
  severity: SubscriptionSeverity;
}

export interface WeeklyQuotaWindow {
  resetAtMs: number;
  remainingPercent: number | null;
}

/** How to show prices. Without a currency or rates, every price keeps its own currency. */
export interface SubscriptionDisplayOptions {
  displayCurrency?: DisplayCurrency;
  fxRates?: FxRatesSnapshot | null;
}

export interface SubscriptionDisplayPrice {
  /** `836 PLN/mo`, or `~836 PLN/mo` when converted. */
  label: string;
  /** The price as it was entered and the rate applied to it; null when nothing was converted. */
  original: { label: string; rate: number } | null;
}

export interface SubscriptionSummary {
  /** Monthly run-rate as entered, one row per currency. */
  monthlyByCurrency: Array<{ currency: string; amount: number }>;
  /** Everything that has an exchange rate, in the display currency; null without one. */
  convertedMonthlyTotal: { currency: DisplayCurrency; amount: number; approximate: boolean } | null;
  /** The rows of `monthlyByCurrency` that `convertedMonthlyTotal` leaves out. */
  unconvertedByCurrency: Array<{ currency: string; amount: number }>;
  nextBilling: {
    paidUntilMs: number;
    autoRenew: boolean | null;
    priceLabel: string | null;
  } | null;
  cutoffEndingCount: number;
}

const DUE_SOON_MS = 7 * DAY_MS;
/** Further away than this, a date without its year is ambiguous. */
const SHOW_YEAR_AFTER_DAYS = 300;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

/* ------------------------------------------------------------- stored values */

/** Last millisecond of a `YYYY-MM-DD` day in local time; null for days that do not exist. */
const endOfLocalDay = (value: string): number | null => {
  const match = DATE_ONLY.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, 23, 59, 59, 999);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : null;
};

export function parsePaidUntilMs(value: string | number | null | undefined): number | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (DATE_ONLY.test(trimmed)) return endOfLocalDay(trimmed);
  }
  return resolveResetMs([value]);
}

const parsePaidUntil = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (DATE_ONLY.test(trimmed)) return endOfLocalDay(trimmed) === null ? null : trimmed;
  return ISO_TIMESTAMP.test(trimmed) && parseIsoToMs(trimmed) !== null ? trimmed : null;
};

const isEmptyMeta = (meta: AuthFileSubscriptionMeta): boolean =>
  Object.values(meta).every((value) => value === null || value === undefined);

/** Read the `lgb_subscription` object of an auth file. Invalid fields are dropped one by one. */
export function parseAuthFileSubscriptionMeta(raw: unknown): AuthFileSubscriptionMeta | null {
  if (!isRecord(raw)) return null;
  const meta: AuthFileSubscriptionMeta = {
    paidUntil: parsePaidUntil(raw.paid_until),
    price: parsePrice(raw.price),
    currency: parseCurrencyCode(raw.currency),
    billingPeriod: parseBillingPeriod(raw.billing_period),
    autoRenew: typeof raw.auto_renew === 'boolean' ? raw.auto_renew : null,
  };
  return isEmptyMeta(meta) ? null : meta;
}

/** The `lgb_subscription` payload, holding only the fields that are set; null clears it. */
export function serializeAuthFileSubscriptionMeta(
  meta: AuthFileSubscriptionMeta | null
): Record<string, unknown> | null {
  if (!meta) return null;
  const fields = {
    paid_until: meta.paidUntil,
    price: meta.price,
    currency: meta.currency,
    billing_period: meta.billingPeriod,
    auto_renew: meta.autoRenew,
  };
  const set = Object.entries(fields).filter(([, value]) => value !== null && value !== undefined);
  return set.length > 0 ? Object.fromEntries(set) : null;
}

/* ------------------------------------------------------------- weekly window */

/** What counts as "the weekly limit". Kimi's monthly total (720h) must not be called weekly. */
const WEEKLY_MIN_HOURS = 72;
const WEEKLY_MAX_HOURS = 14 * 24;

interface WindowCandidate {
  id?: string;
  resetAtMs: unknown;
  periodHours: unknown;
  remainingPercent: number | null;
}

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const percent = (value: number | null): number | null =>
  value === null ? null : Math.min(100, Math.max(0, value));

const remainingFromUsed = (used: unknown): number | null => {
  const value = finite(used);
  return value === null ? null : percent(100 - value);
};

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** The provider states disagree about where a window lives, so each is read on its own terms. */
const collectWindows = (
  providerType: string | null | undefined,
  quota: Record<string, unknown>
): WindowCandidate[] => {
  switch (providerType) {
    case 'claude':
    case 'codex':
      return records(quota.windows).map((window) => ({
        id: String(window.id ?? ''),
        resetAtMs: window.resetAtMs,
        periodHours: window.periodHours,
        remainingPercent: remainingFromUsed(window.usedPercent),
      }));
    case 'devin':
      return records(quota.windows).map((window) => ({
        resetAtMs: window.resetAtMs,
        periodHours: window.periodHours,
        remainingPercent: percent(finite(window.remainingPercent)),
      }));
    case 'antigravity':
    case 'plugin':
      return records(quota.groups)
        .flatMap((group) => records(group.buckets))
        .map((bucket) => {
          const fraction = finite(bucket.remainingFraction);
          return {
            resetAtMs: bucket.resetAtMs,
            periodHours: bucket.periodHours,
            remainingPercent: percent(fraction === null ? null : fraction * 100),
          };
        });
    case 'kimi':
      return records(quota.rows).map((row) => {
        const used = finite(row.used);
        const limit = finite(row.limit);
        return {
          resetAtMs: row.resetAtMs,
          periodHours: row.periodHours,
          remainingPercent:
            used === null || limit === null || limit <= 0
              ? null
              : percent(((limit - used) / limit) * 100),
        };
      });
    case 'xai': {
      const billing = isRecord(quota.billing) ? quota.billing : null;
      if (billing?.periodType !== 'weekly') return [];
      return [
        {
          resetAtMs: billing.resetAtMs,
          periodHours: billing.periodHours ?? 7 * 24,
          remainingPercent: remainingFromUsed(billing.usagePercent),
        },
      ];
    }
    case 'meta':
      return records(isRecord(quota.data) ? quota.data.windows : null)
        .filter((window) => window.id === 'weekly')
        .map((window) => {
          const resetAt = finite(window.resetAt);
          return {
            resetAtMs: resetAt === null ? null : resetAt * 1000,
            periodHours: 7 * 24,
            remainingPercent: remainingFromUsed(window.usedPercent),
          };
        });
    default:
      return [];
  }
};

/** Model-scoped weekly windows share the account window's length; the account one governs. */
const ACCOUNT_WINDOW_ID: Record<string, string> = { codex: 'weekly', claude: 'seven-day' };

/**
 * The credential's weekly limit: the account window when the provider names one, otherwise the
 * longest weekly-sized window. Independent pools (Antigravity groups) tie on length; the one that
 * resets last is the one a subscription end is most likely to cut off.
 */
export function extractWeeklyQuotaWindow(
  providerType: string | null | undefined,
  quota: unknown
): WeeklyQuotaWindow | null {
  if (!isRecord(quota)) return null;
  const windows = collectWindows(providerType, quota).flatMap((window) => {
    const resetAtMs = finite(window.resetAtMs);
    const periodHours = finite(window.periodHours);
    return resetAtMs !== null &&
      periodHours !== null &&
      periodHours >= WEEKLY_MIN_HOURS &&
      periodHours <= WEEKLY_MAX_HOURS
      ? [{ id: window.id, resetAtMs, periodHours, remainingPercent: window.remainingPercent }]
      : [];
  });
  const accountId = ACCOUNT_WINDOW_ID[providerType ?? ''];
  const chosen =
    windows.find((window) => accountId !== undefined && window.id === accountId) ??
    windows.sort(
      (a, b) =>
        b.periodHours - a.periodHours ||
        b.resetAtMs - a.resetAtMs ||
        (b.remainingPercent ?? -1) - (a.remainingPercent ?? -1)
    )[0];
  return chosen ? { resetAtMs: chosen.resetAtMs, remainingPercent: chosen.remainingPercent } : null;
}

/* ---------------------------------------------------------------- resolution */

const pad = (value: number) => String(value).padStart(2, '0');

const toLocalDate = (ms: number): string => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** Whole local calendar days from `nowMs` to `targetMs`; a DST change never shifts the count. */
const calendarDaysBetween = (nowMs: number, targetMs: number): number => {
  const dayNumber = (ms: number) => {
    const date = new Date(ms);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
  };
  return dayNumber(targetMs) - dayNumber(nowMs);
};

/** What the provider itself reports. Only Codex reports a renewal date, and none report a price. */
const resolveAutomatic = (
  file: AuthFileItem,
  providerType: string | null | undefined,
  quota: unknown,
  nowMs: number
) => {
  if (providerType !== 'codex') {
    return { paidUntilMs: null, autoRenew: null, billingPeriod: null, currency: null };
  }
  const state: Partial<CodexQuotaState> = isRecord(quota) ? quota : {};
  let paidUntilMs = parsePaidUntilMs(state.subscriptionActiveUntil);
  if (paidUntilMs === null) {
    // The id_token keeps the date from the last sign-in or token refresh. A future date is good
    // before the first quota read; a past one usually means "renewed since", not "expired".
    const fromFile = parsePaidUntilMs(resolveCodexSubscriptionActiveUntil(file));
    if (fromFile !== null && fromFile >= nowMs) paidUntilMs = fromFile;
  }
  return {
    paidUntilMs,
    autoRenew: state.subscriptionWillRenew ?? null,
    billingPeriod: state.subscriptionBillingPeriod ?? null,
    currency: state.subscriptionCurrency ?? null,
  };
};

export function resolveCredentialSubscription({
  file,
  providerType,
  meta,
  quota,
  nowMs,
  planPrices,
  cachedPlanKey,
}: {
  file: AuthFileItem;
  providerType: string | null | undefined;
  meta: AuthFileSubscriptionMeta | null | undefined;
  quota: unknown;
  nowMs: number;
  planPrices?: PlanPriceCatalog;
  /** The plan last seen on this credential, for when neither the quota nor the file names it. */
  cachedPlanKey?: string | null;
}): ResolvedSubscriptionBilling {
  const automatic = resolveAutomatic(file, providerType, quota, nowMs);
  const manualMs = parsePaidUntilMs(meta?.paidUntil);
  const paidUntilMs = manualMs ?? automatic.paidUntilMs;
  const detectedPlan = resolveCredentialPlan(file, providerType, quota, cachedPlanKey);
  const planPrice =
    (detectedPlan && planPrices?.[detectedPlan.provider]?.plans[detectedPlan.planKey]) ?? null;
  const manualPrice = meta?.price ?? null;
  const priceSource = manualPrice !== null ? 'manual' : planPrice ? 'plan' : null;
  const price = manualPrice ?? planPrice?.price ?? null;
  // A price, its currency and its cycle belong together, so they come from the same source.
  const terms = priceSource === 'plan' ? planPrice : meta;
  const autoRenew = meta?.autoRenew ?? automatic.autoRenew;

  const weekly = extractWeeklyQuotaWindow(providerType, quota);
  const isExpired = paidUntilMs !== null && paidUntilMs < nowMs;
  const isDueSoon = paidUntilMs !== null && !isExpired && paidUntilMs - nowMs <= DUE_SOON_MS;
  const cutsOffWeeklyWindow =
    paidUntilMs !== null &&
    !isExpired &&
    weekly !== null &&
    weekly.resetAtMs > nowMs &&
    paidUntilMs < weekly.resetAtMs;

  let severity: SubscriptionSeverity = 'none';
  if (isExpired) severity = 'expired';
  else if (cutsOffWeeklyWindow) {
    severity = autoRenew === false ? 'cutoff-ending' : 'cutoff-renewing';
  } else if (isDueSoon) severity = 'due-soon';
  else if (paidUntilMs !== null || price !== null) severity = 'ok';

  return {
    paidUntilMs,
    paidUntilDate: paidUntilMs === null ? null : toLocalDate(paidUntilMs),
    paidUntilSource: manualMs !== null ? 'manual' : paidUntilMs !== null ? 'api' : null,
    price,
    priceSource,
    currency: terms?.currency ?? automatic.currency,
    billingPeriod: terms?.billingPeriod ?? automatic.billingPeriod ?? 'monthly',
    planPrice,
    detectedPlan,
    autoRenew,
    hasAnyData: paidUntilMs !== null || price !== null,
    hasManualData: Boolean(meta) && !isEmptyMeta(meta as AuthFileSubscriptionMeta),
    daysRemaining: paidUntilMs === null ? null : calendarDaysBetween(nowMs, paidUntilMs),
    isExpired,
    isDueSoon,
    weeklyResetAtMs: weekly?.resetAtMs ?? null,
    weeklyRemainingPercent: weekly?.remainingPercent ?? null,
    cutsOffWeeklyWindow,
    severity,
  };
}

/* ---------------------------------------------------------------- formatting */

/** An unexpected locale or currency throws RangeError; the default locale beats no card at all. */
const withLocale = <T>(locale: string | undefined, build: (locale?: string) => T): T => {
  try {
    return build(locale);
  } catch {
    return build(undefined);
  }
};

/** `400 PLN/mo`, `€200/mo`, `$2,400/yr`: a symbol leads the amount, a bare code follows it. */
export function formatSubscriptionPrice(
  price: number | null | undefined,
  currency: string | null | undefined,
  billingPeriod: SubscriptionBillingPeriod | null | undefined,
  locale?: string
): string | null {
  if (typeof price !== 'number' || !Number.isFinite(price)) return null;
  const digits = {
    minimumFractionDigits: Number.isInteger(Math.round(price * 100) / 100) ? 0 : 2,
    maximumFractionDigits: 2,
  };
  const code = parseCurrencyCode(currency);
  const amount = withLocale(locale, (tag) => {
    const plain = () => new Intl.NumberFormat(tag, digits).format(price);
    if (!code) return plain();
    const formatter = new Intl.NumberFormat(tag, { style: 'currency', currency: code, ...digits });
    const symbol = formatter.formatToParts(price).find((part) => part.type === 'currency')?.value;
    return symbol === code ? `${plain()} ${code}` : formatter.format(price);
  });
  return `${amount}${billingPeriod === 'yearly' ? '/yr' : '/mo'}`;
}

/** A price in the display currency, or in its own when it cannot be converted. */
export function formatSubscriptionDisplayPrice(
  price: number | null | undefined,
  currency: string | null | undefined,
  billingPeriod: SubscriptionBillingPeriod | null | undefined,
  locale?: string,
  { displayCurrency, fxRates }: SubscriptionDisplayOptions = {}
): SubscriptionDisplayPrice | null {
  const native = formatSubscriptionPrice(price, currency, billingPeriod, locale);
  if (native === null) return null;
  const shown =
    displayCurrency && convertCurrency(price as number, currency, displayCurrency, fxRates);
  if (!shown?.converted || shown.rateUsed === null) return { label: native, original: null };
  const label = formatSubscriptionPrice(shown.amount, shown.currency, billingPeriod, locale);
  return { label: `~${label}`, original: { label: native, rate: shown.rateUsed } };
}

/** `Jan 15`, with the year only when the day is far enough away to be ambiguous. */
export function formatPaidUntilDate(paidUntilMs: number, nowMs: number, locale?: string): string {
  const far = Math.abs(calendarDaysBetween(nowMs, paidUntilMs)) > SHOW_YEAR_AFTER_DAYS;
  return withLocale(locale, (tag) =>
    new Intl.DateTimeFormat(tag, {
      month: 'short',
      day: 'numeric',
      ...(far ? { year: 'numeric' } : {}),
    }).format(paidUntilMs)
  );
}

/** `in 17d`, `tomorrow`, `today`, `3d ago`. */
export function formatPaidUntilCountdown(
  paidUntilMs: number,
  nowMs: number,
  locale?: string
): string {
  return withLocale(locale, (tag) =>
    new Intl.RelativeTimeFormat(tag, { numeric: 'auto', style: 'narrow' }).format(
      calendarDaysBetween(nowMs, paidUntilMs),
      'day'
    )
  );
}

/* ------------------------------------------------------------------- summary */

/**
 * Totals for a page header. A subscription that has lapsed no longer costs anything, unless it is
 * marked as renewing: then its typed date is simply out of date.
 */
export function summarizeSubscriptions(
  resolvedList: readonly ResolvedSubscriptionBilling[],
  nowMs: number,
  locale?: string,
  options: SubscriptionDisplayOptions = {}
): SubscriptionSummary {
  const totals = new Map<string, number>();
  let next: ResolvedSubscriptionBilling | null = null;
  let cutoffEndingCount = 0;

  for (const resolved of resolvedList) {
    if (resolved.severity === 'cutoff-ending') cutoffEndingCount += 1;
    if (
      resolved.price !== null &&
      resolved.currency !== null &&
      (!resolved.isExpired || resolved.autoRenew === true)
    ) {
      const monthly = resolved.billingPeriod === 'yearly' ? resolved.price / 12 : resolved.price;
      totals.set(resolved.currency, (totals.get(resolved.currency) ?? 0) + monthly);
    }
    if (
      resolved.paidUntilMs !== null &&
      resolved.paidUntilMs >= nowMs &&
      (next === null || resolved.paidUntilMs < (next.paidUntilMs as number))
    ) {
      next = resolved;
    }
  }

  const monthlyByCurrency = [...totals]
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
  const { displayCurrency, fxRates } = options;
  const unconvertedByCurrency: SubscriptionSummary['unconvertedByCurrency'] = [];
  const converted = monthlyByCurrency.flatMap((row) => {
    const shown =
      displayCurrency && fxRates
        ? convertCurrency(row.amount, row.currency, displayCurrency, fxRates)
        : null;
    if (shown && shown.rateUsed !== null) return [shown];
    unconvertedByCurrency.push(row);
    return [];
  });
  const convertedMonthlyTotal =
    displayCurrency && converted.length > 0
      ? {
          currency: displayCurrency,
          amount: Math.round(converted.reduce((sum, row) => sum + row.amount, 0) * 100) / 100,
          approximate: converted.some((row) => row.converted),
        }
      : null;

  return {
    monthlyByCurrency,
    convertedMonthlyTotal,
    unconvertedByCurrency,
    nextBilling: next && {
      paidUntilMs: next.paidUntilMs as number,
      autoRenew: next.autoRenew,
      priceLabel:
        formatSubscriptionDisplayPrice(
          next.price,
          next.currency,
          next.billingPeriod,
          locale,
          options
        )?.label ?? null,
    },
    cutoffEndingCount,
  };
}

/* ---------------------------------------------------------------- edit form */

export interface SubscriptionFormValues {
  /** `YYYY-MM-DD`, or blank to follow the provider's own date. */
  paidUntil: string;
  autoRenew: boolean;
  /** The operator picked the renewal setting, now or earlier; false while it is only a default. */
  autoRenewChosen: boolean;
  /** Raw input text; blank or 0 means "no price". */
  price: string;
  currency: string;
  billingPeriod: SubscriptionBillingPeriod;
}

/**
 * `automatic` is the credential resolved without its typed values. Its plan price is offered as
 * currency and cycle only: with the price itself filled in, saving a date would pin the price and
 * the account would no longer follow its plan.
 */
export function subscriptionFormValues(
  meta: AuthFileSubscriptionMeta | null,
  automatic: ResolvedSubscriptionBilling
): SubscriptionFormValues {
  const manualMs = parsePaidUntilMs(meta?.paidUntil);
  return {
    paidUntil: manualMs === null ? '' : toLocalDate(manualMs),
    autoRenew: meta?.autoRenew ?? automatic.autoRenew ?? true,
    autoRenewChosen: typeof meta?.autoRenew === 'boolean',
    price: meta?.price ? String(meta.price) : '',
    currency: meta?.currency ?? automatic.currency ?? SUBSCRIPTION_CURRENCIES[0],
    billingPeriod: meta?.billingPeriod ?? automatic.billingPeriod,
  };
}

export type SubscriptionFormResult =
  | { ok: true; meta: AuthFileSubscriptionMeta | null }
  | { ok: false; invalid: { paidUntil: boolean; price: boolean } };

/**
 * Validate the form and keep only what the operator actually decided. Codex reports `will_renew`
 * itself, possibly after this form was opened, so its default is never stored: adding a price must
 * not hide a later cancellation.
 */
export function buildSubscriptionMeta(
  values: SubscriptionFormValues,
  automatic: ResolvedSubscriptionBilling,
  providerType: string | null | undefined
): SubscriptionFormResult {
  const paidUntil = values.paidUntil.trim();
  const price = parsePriceInput(values.price);
  const invalid = {
    paidUntil: paidUntil !== '' && endOfLocalDay(paidUntil) === null,
    price: price === null,
  };
  if (invalid.paidUntil || price === null) return { ok: false, invalid };

  const hasPrice = price > 0;
  // With no date from either side there is nothing for a renewal setting to describe. A plan price
  // counts only for a setting the operator picked, or opening and saving would store the default.
  const describesRenewal =
    hasPrice ||
    paidUntil !== '' ||
    automatic.paidUntilMs !== null ||
    (automatic.price !== null && values.autoRenewChosen);
  const decided = values.autoRenewChosen || providerType !== 'codex';
  const meta: AuthFileSubscriptionMeta = {
    paidUntil: paidUntil || null,
    price: hasPrice ? price : null,
    currency: hasPrice ? parseCurrencyCode(values.currency) : null,
    billingPeriod: hasPrice ? values.billingPeriod : null,
    autoRenew:
      describesRenewal && decided && values.autoRenew !== automatic.autoRenew
        ? values.autoRenew
        : null,
  };
  return { ok: true, meta: isEmptyMeta(meta) ? null : meta };
}
