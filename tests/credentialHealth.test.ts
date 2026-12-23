import { describe, expect, test } from 'bun:test';
import { countCredentialHealth } from '@/features/authFiles/credentialHealth';
import type { AuthFileStatusBarData } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import type { AuthFileItem } from '@/types';

const file = (authIndex: string, extra: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name: `${authIndex}.json`,
  authIndex,
  ...extra,
});
const traffic = (totalSuccess: number, totalFailure = 0) =>
  ({ totalSuccess, totalFailure }) as AuthFileStatusBarData;

describe('credential health summary', () => {
  test('counts every credential once, by its most important state', () => {
    const files = [
      file('live'),
      file('failing-only'),
      file('quiet'),
      file('warned', { statusMessage: 'token expires soon' }),
      file('down', { unavailable: true, statusMessage: 'quota' }),
      file('off', { disabled: true, unavailable: true }),
    ];
    const recent = new Map([
      ['live', traffic(3)],
      ['failing-only', traffic(0, 2)],
      ['quiet', traffic(0)],
      ['off', traffic(9)],
    ]);
    const counts = countCredentialHealth(files, recent);
    expect(counts).toEqual({ live: 2, idle: 1, warning: 1, problem: 1, disabled: 1 });
    expect(Object.values(counts).reduce((sum, value) => sum + value, 0)).toBe(files.length);
  });
});
