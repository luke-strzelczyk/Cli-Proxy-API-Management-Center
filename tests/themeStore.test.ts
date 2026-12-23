import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { useThemeStore } from '@/stores/useThemeStore';

const attributes = new Map<string, string>();
let systemDark = false;
const saved = { document: globalThis.document, window: globalThis.window };

beforeAll(() => {
  Object.assign(globalThis, {
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
    },
    window: { matchMedia: () => ({ matches: systemDark }) },
  });
});
afterAll(() => {
  Object.assign(globalThis, saved);
});

const applied = (theme: 'auto' | 'light' | 'white' | 'dark', dark: boolean) => {
  systemDark = dark;
  useThemeStore.getState().setTheme(theme);
  return attributes.get('data-theme');
};

describe('theme choice', () => {
  test('follow system resolves to warm paper by day and dark by night', () => {
    expect(applied('auto', false)).toBe('light');
    expect(applied('auto', true)).toBe('dark');
  });

  test('an explicit choice wins over the system, also Wool Paper on a dark system', () => {
    for (const dark of [false, true]) {
      expect(applied('light', dark)).toBe('light');
      expect(applied('white', dark)).toBe('white');
      expect(applied('dark', dark)).toBe('dark');
    }
  });

  test('the picker swatches show the surfaces each theme really paints', () => {
    const styles = readFileSync('src/styles/lgb.scss', 'utf8');
    const layout = readFileSync('src/components/layout/MainLayout.tsx', 'utf8');
    const token = (mixin: string, name: string) => {
      const block = styles.slice(styles.indexOf(`@mixin ${mixin} {`));
      return block.slice(0, block.indexOf('\n}')).match(new RegExp(`--${name}: (#[0-9a-f]+)`))?.[1];
    };
    const surfaces = [
      ['light', 'lgb-light'],
      ['white', 'lgb-white'],
      ['dark', 'lgb-dark'],
    ].map(([key, mixin]) => {
      const card = layout.slice(layout.indexOf(`key: '${key}',\n    labelKey: 'theme.`));
      const bg = token(mixin, 'bg-secondary');
      const primary = token(mixin, 'bg-primary');
      expect(bg).toBeDefined();
      expect(card).toMatch(new RegExp(`^[^}]*bg: '${bg}',\\s*card: '${primary}'`));
      return `${bg}/${primary}`;
    });
    expect(new Set(surfaces).size).toBe(3);
  });
});
