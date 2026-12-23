/**
 * letsgobold: Rows became the default card layout. Auth Files writes its layout on every visit,
 * so browsers hold a stored `even` nobody chose. Once per browser that value moves to `rows`;
 * afterwards every choice, including `even`, persists as usual.
 *
 * Both page keys move together: with one flag, whichever page opened first would otherwise
 * leave the other on `even` for good.
 */
export const ROWS_DEFAULT_MIGRATED_KEY = 'lgb.rowsDefaultMigrated.v1';
export const ROWS_DEFAULT_LAYOUT_KEYS = [
  'authFilesPage.cardLayout',
  'quotaPage.cardLayout',
] as const;

/** Call before reading either page's stored layout. */
export function migrateRowsDefault(): void {
  if (typeof window === 'undefined') return;
  try {
    const storage = window.localStorage;
    if (storage.getItem(ROWS_DEFAULT_MIGRATED_KEY)) return;
    for (const key of ROWS_DEFAULT_LAYOUT_KEYS) {
      if (storage.getItem(key) === 'even') storage.setItem(key, 'rows');
    }
    storage.setItem(ROWS_DEFAULT_MIGRATED_KEY, '1');
  } catch {
    // Storage is blocked: readCardLayout falls back to the default anyway.
  }
}
