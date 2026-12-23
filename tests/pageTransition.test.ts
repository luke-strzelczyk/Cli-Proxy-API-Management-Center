import { describe, expect, test } from 'bun:test';
import type { Location } from 'react-router-dom';
import {
  beginTransition,
  currentLayer,
  initialPageState,
  resolveDirection,
  settleTransition,
  type Transition,
} from '@/components/common/pageTransitionModel';

const at = (pathname: string, extra: Partial<Location> = {}): Location => ({
  pathname,
  search: '',
  hash: '',
  state: null,
  key: 'default', // what the hash router reports for every externally edited hash
  ...extra,
});
const ios = (direction: Transition['direction'] = 'forward'): Transition => ({
  direction,
  variant: 'ios',
});
const vertical = (): Transition => ({ direction: 'forward', variant: 'vertical' });
const paths = (state: ReturnType<typeof initialPageState>) =>
  state.layers.map((layer) => `${layer.status}:${layer.location.pathname}`);

describe('page transition layers', () => {
  test('follows consecutive navigations that share the key "default"', () => {
    const first = ios();
    let state = beginTransition(
      initialPageState(at('/auth-files')),
      at('/auth-files/oauth-excluded'),
      first
    );
    state = settleTransition(state, first);
    state = beginTransition(state, at('/auth-files/oauth-model-alias'), ios());
    expect(currentLayer(state).location.pathname).toBe('/auth-files/oauth-model-alias');
    expect(new Set(state.layers.map((layer) => layer.id)).size).toBe(state.layers.length);
  });

  test('leaves exactly one page mounted once settled, in both variants', () => {
    for (const transition of [ios(), ios('backward'), vertical()]) {
      const state = settleTransition(
        beginTransition(
          initialPageState(at('/quota')),
          at('/auth-files/oauth-excluded'),
          transition
        ),
        transition
      );
      expect(paths(state)).toEqual(['current:/auth-files/oauth-excluded']);
      expect(state.transition).toBeNull();
    }
  });

  test('a navigation mid-transition replaces it and never stacks a third layer', () => {
    const first = vertical();
    const second = vertical();
    let state = beginTransition(initialPageState(at('/')), at('/quota'), first);
    state = beginTransition(state, at('/logs'), second);
    expect(paths(state)).toEqual(['exiting:/quota', 'current:/logs']);
    // The first animation finishing late must not end the second one.
    expect(settleTransition(state, first)).toBe(state);
    expect(paths(settleTransition(state, second))).toEqual(['current:/logs']);
  });

  test('returning to the page being left still ends on that page', () => {
    const back = vertical();
    let state = beginTransition(initialPageState(at('/')), at('/quota'), vertical());
    state = beginTransition(state, at('/'), back);
    expect(paths(settleTransition(state, back))).toEqual(['current:/']);
  });

  test('query changes on the same path keep the mounted page and its entry location', () => {
    const state = initialPageState(at('/plugins', { key: 'a' }));
    expect(beginTransition(state, at('/plugins', { key: 'b', search: '?view=store' }), ios())).toBe(
      state
    );
  });

  test('popping to the section root brings no exit layer', () => {
    const state = beginTransition(
      initialPageState(at('/auth-files/oauth-excluded')),
      at('/auth-files'),
      ios('backward')
    );
    expect(paths(state)).toEqual(['current:/auth-files']);
  });

  test('direction follows the sidebar order; unknown routes move forward', () => {
    expect(resolveDirection(3, 1)).toBe('backward');
    expect(resolveDirection(1, 3)).toBe('forward');
    expect(resolveDirection(2, 2)).toBe('forward');
    expect(resolveDirection(null, 1)).toBe('forward');
  });
});
