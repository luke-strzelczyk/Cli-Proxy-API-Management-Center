import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthFileItem } from '@/types';
import {
  HEALTH_STATES,
  countCredentialHealth,
  type HealthState,
} from '@/features/authFiles/credentialHealth';
import type { AuthFileStatusBarData } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import styles from './VaultPulse.module.scss';

/** Shown even at zero: "no recent traffic" is an answer, "no warnings" is not worth a slot. */
const ALWAYS_SHOWN: ReadonlySet<HealthState> = new Set(['live', 'idle']);

export type VaultPulseProps = {
  files: AuthFileItem[];
  statusBarCache: Map<string, AuthFileStatusBarData>;
};

/**
 * lgb: credential health as labelled counts. Upstream drew one unlabelled bar per credential;
 * what a bar's colour and height meant was written nowhere on the page.
 */
export function VaultPulse({ files, statusBarCache }: VaultPulseProps) {
  const { t } = useTranslation();
  const counts = useMemo(
    () => countCredentialHealth(files, statusBarCache),
    [files, statusBarCache]
  );

  if (files.length === 0) return null;

  return (
    <dl className={styles.health} aria-label={t('auth_files.health_label')}>
      {HEALTH_STATES.filter((state) => counts[state] > 0 || ALWAYS_SHOWN.has(state)).map(
        (state) => (
          <div key={state} className={styles.item} data-state={state}>
            <dt className={styles.label}>{t(`auth_files.health_${state}`)}</dt>
            <dd className={styles.value}>{counts[state]}</dd>
          </div>
        )
      )}
    </dl>
  );
}
