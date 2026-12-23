import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginStoreView } from '@/features/plugins/components/PluginStoreView';
import { filterStoreEntries } from '@/features/plugins/pluginSearch';
import { paginateStore, PLUGIN_STORE_PAGE_SIZE } from '@/features/plugins/pluginStorePaging';
import i18n from '@/i18n';
import type { PluginStoreEntry } from '@/types';

const entry = (index: number): PluginStoreEntry => ({
  storeId: `official/plugin-${index}`,
  sourceId: 'official',
  sourceName: 'official',
  sourceUrl: '',
  id: `plugin-${index}`,
  name: `Plugin number ${index}.`,
  description: '',
  author: '',
  version: '1.0.0',
  repository: '',
  installType: '',
  authRequired: false,
  authConfigured: false,
  platforms: [],
  logo: '',
  homepage: '',
  license: '',
  tags: [],
  installed: false,
  installedVersion: '',
  path: '',
  configured: false,
  registered: false,
  enabled: false,
  effectiveEnabled: false,
  updateAvailable: false,
});
const store = Array.from({ length: 239 }, (_, index) => entry(index + 1));

const render = (entries: PluginStoreEntry[], layout: 'list' | 'cards' = 'list') =>
  renderToStaticMarkup(
    createElement(PluginStoreView, {
      data: { plugins: store, pluginsEnabled: true, pluginsDir: 'plugins', sourceErrors: [] },
      error: null,
      loading: false,
      entries,
      layout,
      query: '',
      connected: true,
      actionBusy: false,
      installingKey: '',
      getLogo: () => '',
      getAction: () => ({ kind: 'install' }),
      onInstall: () => {},
      onRetry: () => {},
      onClearSearch: () => {},
    })
  );
const shownIn = (html: string) => new Set(html.match(/Plugin number \d+\./g) ?? []);

describe('paginateStore', () => {
  test('pages cover every entry once, in order', () => {
    const { pageCount } = paginateStore(store, 1);
    expect(pageCount).toBe(10);
    const pages = Array.from({ length: pageCount }, (_, i) => paginateStore(store, i + 1));
    expect(pages.flatMap((page) => page.items)).toEqual(store);
    expect(pages[0]).toMatchObject({ page: 1, from: 1, to: 24 });
    expect(pages[9]).toMatchObject({ page: 10, from: 217, to: 239 });
  });

  test('clamps a page outside the list to one that exists', () => {
    expect(paginateStore(store.slice(0, 30), 9)).toMatchObject({ page: 2, from: 25, to: 30 });
    expect(paginateStore(store, 0).page).toBe(1);
    expect(paginateStore(store, Number.NaN).page).toBe(1);
    expect(paginateStore([], 3)).toEqual({ items: [], page: 1, pageCount: 1, from: 0, to: 0 });
  });
});

describe('plugin store pager', () => {
  test('renders one page with its range, in both layouts', async () => {
    await i18n.changeLanguage('en');
    for (const layout of ['list', 'cards'] as const) {
      const html = render(store, layout);
      expect(shownIn(html).size).toBe(PLUGIN_STORE_PAGE_SIZE);
      expect(html).toContain('Showing 1–24 of 239');
      expect(html).toContain('Page 1 of 10');
    }
  });

  test('search reaches plugins beyond the first page; a single page has no pager', async () => {
    await i18n.changeLanguage('en');
    const found = filterStoreEntries(store, 'plugin-239', 'en');
    const html = render(found);
    expect([...shownIn(html)]).toEqual(['Plugin number 239.']);
    expect(html).not.toContain('<nav');
  });
});
