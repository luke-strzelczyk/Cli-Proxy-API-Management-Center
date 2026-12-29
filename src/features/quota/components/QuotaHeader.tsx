import { useTranslation } from 'react-i18next';
import { IconDollarSign, IconRefreshCw } from '@/components/ui/icons';
import { useCountUp } from '@/hooks/motion';
import { SubscriptionSummaryMeta } from '@/features/subscription/SubscriptionSummaryMeta';
import type { FxRatesSnapshot } from '@/utils/fxRates';
import type { SubscriptionSummary } from '@/utils/subscriptionBilling';
import styles from './QuotaHeader.module.scss';

const SUMMARY_CLASSES = {
  dot: styles.metaDot,
  text: styles.metaBilling,
  attention: styles.metaAttention,
};

export type QuotaHeaderProps = {
  totalCount: number;
  loadedCount: number;
  attentionCount: number;
  refreshing: boolean;
  disableControls: boolean;
  onRefreshAll: () => void;
  onOpenPlanPrices?: () => void;
  /** Subscription cost and next date; `now` decides whether the year is shown. */
  billingSummary?: SubscriptionSummary;
  /** The rates `billingSummary` was converted with. */
  fxRates?: FxRatesSnapshot | null;
  now?: number;
};

/**
 * 额度页头部：标题领衔 + mono 遥测 meta 行 + 墨色药丸「刷新全部」。
 * 与凭证库头部同语汇。
 *
 * 入场：三处 `data-reveal` 交给页面壳的 useRevealGroup 统一编排
 * （标题 0ms → meta 70ms → 动作 140ms → tabs 210ms）。
 */
export function QuotaHeader(props: QuotaHeaderProps) {
  const {
    totalCount,
    loadedCount,
    attentionCount,
    refreshing,
    disableControls,
    onRefreshAll,
    onOpenPlanPrices,
    billingSummary,
    fxRates,
    now = 0,
  } = props;
  const { t } = useTranslation();
  // 批量结果陆续落地时，「已加载」是页面上唯一滚动的数字
  const displayLoadedCount = useCountUp(loadedCount);

  return (
    <header className={styles.header}>
      <div className={styles.copy}>
        <h1 className={styles.title} data-reveal>
          {t('quota_management.title')}
        </h1>
        <p className={styles.meta} data-reveal>
          <span className={styles.metaTotal}>
            {t('quota_management.meta_credentials', { count: totalCount })}
          </span>
          <span className={styles.metaDot} aria-hidden="true">
            ·
          </span>
          <span className={loadedCount > 0 ? styles.metaLoaded : styles.metaMuted}>
            {t('quota_management.meta_loaded', { count: displayLoadedCount })}
          </span>
          {attentionCount > 0 && (
            <>
              <span className={styles.metaDot} aria-hidden="true">
                ·
              </span>
              <span className={styles.metaAttention}>
                {t('quota_management.meta_attention', { count: attentionCount })}
              </span>
            </>
          )}
          {billingSummary && (
            <SubscriptionSummaryMeta
              summary={billingSummary}
              now={now}
              fxRates={fxRates}
              classes={SUMMARY_CLASSES}
            />
          )}
        </p>
      </div>
      <div className={styles.actions} data-reveal>
        {onOpenPlanPrices && (
          <button
            type="button"
            className={styles.secondaryAction}
            onClick={onOpenPlanPrices}
            disabled={disableControls}
            aria-haspopup="dialog"
          >
            <IconDollarSign size={14} />
            {t('subscription_billing.plan_prices')}
          </button>
        )}
        <button
          type="button"
          className={styles.primaryAction}
          onClick={onRefreshAll}
          disabled={disableControls || refreshing}
        >
          <IconRefreshCw size={14} className={refreshing ? styles.spinning : undefined} />
          {t('quota_management.refresh_all_credentials')}
        </button>
      </div>
    </header>
  );
}
