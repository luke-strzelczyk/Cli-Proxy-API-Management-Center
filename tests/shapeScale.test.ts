import { describe, expect, test } from 'bun:test';

const read = (path: string) => Bun.file(path).text();
const lgb = await read('src/styles/lgb.scss');
const variables = await read('src/styles/variables.scss');

const SCALE = { s: '4px', control: '6px', item: '8px', card: '12px', round: '999px' };

/** The custom properties a theme mixin declares. */
function tokens(mixin: string): Record<string, string> {
  const block = lgb.slice(lgb.indexOf(`@mixin ${mixin} {`));
  return Object.fromEntries(
    [...block.slice(0, block.indexOf('\n}')).matchAll(/^\s*--([\w-]+): ([^;]+);/gm)].map(
      ([, name, value]) => [name, value]
    )
  );
}

const THEMES = {
  light: tokens('lgb-light'),
  white: { ...tokens('lgb-light'), ...tokens('lgb-white') },
  dark: tokens('lgb-dark'),
};

describe('shape scale', () => {
  test('no global reset flattens the corners', () => {
    expect(lgb).not.toMatch(/border-radius:[^;]*!important/);
  });

  test('Sass and CSS define the same five steps', () => {
    for (const [step, value] of Object.entries(SCALE)) {
      expect(variables).toContain(`$radius-${step}: ${value};`);
      expect(THEMES.light[`radius-${step}`]).toBe(value);
      expect(THEMES.dark[`radius-${step}`]).toBe(value);
    }
    for (const alias of ['sm: $radius-control', 'md: $radius-item', 'lg: $radius-card']) {
      expect(variables).toContain(`$radius-${alias};`);
    }
    expect(variables).toContain('$radius-full: $radius-round;');
  });

  test('every hard-coded corner in src is on the scale', async () => {
    // 1-3px are data marks (status blocks, swatches, chart bars), too small for the first step.
    const allowed = new Set(['0', '1px', '2px', '3px', '50%', ...Object.values(SCALE)]);
    const offScale: string[] = [];
    for await (const path of new Bun.Glob('src/**/*.{scss,css,ts,tsx}').scan('.')) {
      const source = (await read(path)).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      const styles = /\.s?css$/.test(path);
      const pattern = styles
        ? /radius[\w-]*:\s*([^;}]+)/g
        : /(?:borderRadius:\s*|\brounded=)([^\n>]+)/g;
      for (const [, value] of source.matchAll(pattern)) {
        // `calc(card - 1px)` is the inner edge of a 1px border, still the card step.
        for (const [length] of value.matchAll(/(?<![\w.-])\d*\.?\d+(?:px|rem|em|%)?/g)) {
          const normalized = styles || /[a-z%]$/.test(length) ? length : `${length}px`;
          if (!allowed.has(normalized) && normalized !== '0px') offScale.push(`${path}: ${value}`);
        }
      }
    }
    expect(offScale).toEqual([]);
  });
});

describe('letsgobold colours', () => {
  test('surfaces, ink and coral are unchanged', () => {
    const core = (theme: Record<string, string>) =>
      ['bg-secondary', 'bg-primary', 'text-primary', 'primary-hover'].map((name) => theme[name]);
    expect(core(THEMES.light)).toEqual(['#f1efe8', '#fcfbf7', '#282828', '#e37565']);
    expect(core(THEMES.white)).toEqual(['#f5f5f3', '#ffffff', '#282828', '#e37565']);
    expect(core(THEMES.dark)).toEqual(['#101010', '#191919', '#f1efe8', '#e37565']);
  });

  test('the active sidebar item keeps AAA text contrast in every theme', () => {
    const hex = (value: string) =>
      [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16));
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const [name, theme] of Object.entries(THEMES)) {
      const [r, g, b, alpha] = theme['lgb-accent-soft'].match(/[\d.]+/g)!.map(Number);
      const ground = hex(theme['bg-primary']).map(
        (channel, index) => [r, g, b][index] * alpha + channel * (1 - alpha)
      );
      const [light, dark] = [luminance(hex(theme['text-primary'])), luminance(ground)].sort(
        (a, b) => b - a
      );
      const ratio = (light + 0.05) / (dark + 0.05);
      expect(ratio, `${name}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(7);
    }
  });
});
