import { useTranslation } from 'react-i18next';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { IconDollarSign, IconRefreshCw, IconSidebarQuota, IconUpload } from '@/components/ui/icons';
import { useRevealGroup } from '@/hooks/motion';
import { SubscriptionSummaryMeta } from '@/features/subscription/SubscriptionSummaryMeta';
import type { FxRatesSnapshot } from '@/utils/fxRates';
import type { SubscriptionSummary } from '@/utils/subscriptionBilling';
import styles from './VaultHeader.module.scss';

const SUMMARY_CLASSES = {
  dot: styles.metaDot,
  text: styles.metaBilling,
  attention: styles.metaProblem,
};

export type VaultHeaderProps = {
  syncingModelCatalog?: boolean;
  onSyncModelCatalog?: () => void;
  modelCatalogSyncDisabled?: boolean;
  totalCount: number;
  activeCount: number;
  problemCount: number;
  loading: boolean;
  refreshing: boolean;
  uploading: boolean;
  disableControls: boolean;
  onUpload: () => void;
  onRefresh: () => void;
  refreshingCredentials?: boolean;
  credentialRefreshDisabled?: boolean;
  onRefreshCredentials?: () => void;
  /** lgb: load quotas for the credentials on the current page. */
  onRefreshQuotas?: () => void;
  refreshingQuotas?: boolean;
  quotaRefreshDisabled?: boolean;
  onOpenPlanPrices?: () => void;
  /** lgb: subscription cost and next date; `now` decides whether the year is shown. */
  billingSummary?: SubscriptionSummary;
  /** The rates `billingSummary` was converted with. */
  fxRates?: FxRatesSnapshot | null;
  now?: number;
};

/**
 * 凭证库头部：标题 + mono 遥测 meta 行 + 动作区。
 * meta 行同时承载 VaultPulse 的文字等价信息（谱条本身 aria-hidden）。
 */
export function VaultHeader(props: VaultHeaderProps) {
  const {
    syncingModelCatalog = false,
    onSyncModelCatalog,
    modelCatalogSyncDisabled = false,
    totalCount,
    activeCount,
    problemCount,
    loading,
    refreshing,
    uploading,
    disableControls,
    onUpload,
    onRefresh,
    refreshingCredentials = false,
    credentialRefreshDisabled = false,
    onRefreshCredentials,
    onRefreshQuotas,
    refreshingQuotas = false,
    quotaRefreshDisabled = false,
    onOpenPlanPrices,
    billingSummary,
    fxRates,
    now = 0,
  } = props;
  const { t } = useTranslation();
  const revealRef = useRevealGroup<HTMLElement>();

  return (
    <header className={styles.header} ref={revealRef}>
      <div className={styles.copy}>
        <h1 className={styles.title} data-reveal>
          {t('auth_files.title')}
        </h1>
        <p className={styles.meta} data-reveal>
          <span className={styles.metaTotal}>
            {t('auth_files.meta_total', { count: totalCount })}
          </span>
          <span className={styles.metaDot} aria-hidden="true">
            ·
          </span>
          <span className={activeCount > 0 ? styles.metaActive : styles.metaMuted}>
            {t('auth_files.meta_active', { count: activeCount })}
          </span>
          {problemCount > 0 && (
            <>
              <span className={styles.metaDot} aria-hidden="true">
                ·
              </span>
              <span className={styles.metaProblem}>
                {t('auth_files.meta_problem', { count: problemCount })}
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
        {onSyncModelCatalog && (
          <button
            type="button"
            className={styles.ghostAction}
            onClick={onSyncModelCatalog}
            disabled={modelCatalogSyncDisabled || syncingModelCatalog}
            aria-busy={syncingModelCatalog}
          >
            {syncingModelCatalog ? <LoadingSpinner size={14} /> : <IconRefreshCw size={14} />}
            {t('auth_files.sync_catalog_button')}
          </button>
        )}
        {onRefreshCredentials && (
          <button
            type="button"
            className={styles.ghostAction}
            onClick={onRefreshCredentials}
            disabled={
              disableControls || loading || refreshingCredentials || credentialRefreshDisabled
            }
          >
            {refreshingCredentials ? <LoadingSpinner size={14} /> : <IconRefreshCw size={14} />}
            {t('auth_files.refresh_all_button')}
          </button>
        )}
        <button
          type="button"
          className={styles.ghostAction}
          onClick={onRefresh}
          disabled={loading || refreshing}
        >
          <IconRefreshCw size={14} className={refreshing ? styles.spinning : undefined} />
          {t('common.refresh')}
        </button>
        {onOpenPlanPrices && (
          <button
            type="button"
            className={styles.ghostAction}
            onClick={onOpenPlanPrices}
            disabled={disableControls}
            aria-haspopup="dialog"
          >
            <IconDollarSign size={14} />
            {t('subscription_billing.plan_prices')}
          </button>
        )}
        {onRefreshQuotas && (
          <button
            type="button"
            className={styles.secondaryAction}
            onClick={onRefreshQuotas}
            disabled={disableControls || loading || refreshingQuotas || quotaRefreshDisabled}
            aria-busy={refreshingQuotas}
            title={t('auth_files.quota_refresh_all_hint')}
          >
            {refreshingQuotas ? <LoadingSpinner size={14} /> : <IconSidebarQuota size={15} />}
            {t('auth_files.quota_refresh_all')}
          </button>
        )}
        <button
          type="button"
          className={styles.primaryAction}
          onClick={onUpload}
          disabled={disableControls || uploading}
        >
          {uploading ? <LoadingSpinner size={14} /> : <IconUpload size={15} />}
          {t('auth_files.upload_button')}
        </button>
      </div>
    </header>
  );
}
