import type { Location } from 'react-router-dom';
import type { LayerStatus } from './PageTransitionLayer';

export type TransitionDirection = 'forward' | 'backward';
export type TransitionVariant = 'vertical' | 'ios';

export type Layer = {
  /**
   * Own identity, never `location.key`: the hash router reports the key `default` for every
   * location it did not create itself (an edited address bar, a plain `#/…` link). Keyed by it,
   * two such pages look like one, and the second navigation is dropped.
   */
  id: number;
  location: Location;
  status: LayerStatus;
};

export type Transition = {
  direction: TransitionDirection;
  variant: TransitionVariant;
};

export type PageTransitionState = {
  layers: Layer[];
  /** A new object per transition; null at rest. */
  transition: Transition | null;
};

export const initialPageState = (location: Location): PageTransitionState => ({
  layers: [{ id: 0, location, status: 'current' }],
  transition: null,
});

export const currentLayer = (state: PageTransitionState): Layer =>
  state.layers.find((layer) => layer.status === 'current') ?? state.layers[state.layers.length - 1];

export const resolveDirection = (from: number | null, to: number | null): TransitionDirection =>
  from !== null && to !== null && to < from ? 'backward' : 'forward';

/** Popping back to the section root shows no exit layer: the parent page simply slides in. */
const skipsExitLayer = (from: string, to: string, { variant, direction }: Transition): boolean => {
  if (variant !== 'ios' || direction !== 'backward') return false;
  const fromSegments = from.split('/').filter(Boolean);
  const toSegments = to.split('/').filter(Boolean);
  return toSegments.length === 1 && fromSegments[0] === toSegments[0];
};

/**
 * Start moving to `location`. Also valid while another transition runs: the page that was
 * entering becomes the one that leaves, and anything already leaving is dropped, so there are
 * never more than two layers.
 *
 * A change within the same path keeps the state object: pages own their query string and rely
 * on the layer's location staying as it was on entry.
 */
export function beginTransition(
  state: PageTransitionState,
  location: Location,
  transition: Transition
): PageTransitionState {
  const previous = currentLayer(state);
  if (previous.location.pathname === location.pathname) return state;
  const id = Math.max(...state.layers.map((layer) => layer.id)) + 1;
  const entering: Layer = { id, location, status: 'current' };
  return {
    layers: skipsExitLayer(previous.location.pathname, location.pathname, transition)
      ? [entering]
      : [{ ...previous, status: 'exiting' }, entering],
    transition,
  };
}

/** End `transition`, leaving only the current page. A no-op once a newer one has replaced it. */
export function settleTransition(
  state: PageTransitionState,
  transition: Transition
): PageTransitionState {
  if (state.transition !== transition) return state;
  return { layers: [currentLayer(state)], transition: null };
}
