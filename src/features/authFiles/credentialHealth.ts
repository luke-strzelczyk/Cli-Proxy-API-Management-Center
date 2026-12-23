import type { AuthFileItem } from '@/types';
import { hasAuthFileStatusWarning } from './constants';
import type { AuthFileStatusBarData } from './hooks/useAuthFilesStatusBarCache';

export const HEALTH_STATES = ['live', 'idle', 'warning', 'problem', 'disabled'] as const;
export type HealthState = (typeof HEALTH_STATES)[number];

const healthOf = (
  file: AuthFileItem,
  statusBarCache: Map<string, AuthFileStatusBarData>
): HealthState => {
  if (file.disabled === true) return 'disabled';
  if (file.unavailable === true) return 'problem';
  if (hasAuthFileStatusWarning(file)) return 'warning';
  const recent = typeof file.authIndex === 'string' ? statusBarCache.get(file.authIndex) : null;
  return recent && recent.totalSuccess + recent.totalFailure > 0 ? 'live' : 'idle';
};

/** Every credential counted once, by its most important state, so the numbers add up. */
export function countCredentialHealth(
  files: AuthFileItem[],
  statusBarCache: Map<string, AuthFileStatusBarData>
): Record<HealthState, number> {
  const counts = { live: 0, idle: 0, warning: 0, problem: 0, disabled: 0 };
  for (const file of files) counts[healthOf(file, statusBarCache)] += 1;
  return counts;
}
