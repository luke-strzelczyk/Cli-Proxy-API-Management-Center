import { ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, type Location } from 'react-router-dom';
import { animate } from 'motion/mini';
import type { AnimationPlaybackControlsWithThen } from 'motion-dom';
import {
  PAGE_TRANSITION_LAYER_CONTEXT_VALUES,
  PageTransitionLayerContext,
} from './PageTransitionLayer';
import {
  beginTransition,
  currentLayer,
  initialPageState,
  resolveDirection,
  settleTransition,
  type TransitionVariant,
} from './pageTransitionModel';
import './PageTransition.scss';

interface PageTransitionProps {
  render: (location: Location) => ReactNode;
  getRouteOrder?: (pathname: string) => number | null;
  getTransitionVariant?: (fromPathname: string, toPathname: string) => TransitionVariant;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
}

// Premium personality: enter > exit, decelerate-in / accelerate-out.
const VERTICAL_ENTER_DURATION = 0.36;
const VERTICAL_EXIT_DURATION = 0.22;
const VERTICAL_ENTER_DISTANCE = 28;
const VERTICAL_EXIT_DISTANCE = 12;
const REDUCED_MOTION_DURATION = 0.15;

const IOS_TRANSITION_DURATION = 0.44;
const IOS_ENTER_FROM_X_PERCENT = 100;
const IOS_EXIT_TO_X_PERCENT_FORWARD = -22;
const IOS_EXIT_TO_X_PERCENT_BACKWARD = 100;
const IOS_ENTER_FROM_X_PERCENT_BACKWARD = -22;
const IOS_BACKGROUND_SCALE = 0.96;
const IOS_BACKGROUND_OPACITY = 0.5;
/** Slack after the longest animation before a transition is settled by force. */
const SETTLE_GRACE_MS = 200;
const IOS_SHADOW_VALUE = '-20px 0 36px rgba(0, 0, 0, 0.20)';

// easeOutQuart: powerful but elegant deceleration for hero entrances.
const easeOutQuart = (progress: number) => 1 - (1 - progress) ** 4;
// easeInQuad: gentle start, accelerates away — exits should not linger.
const easeInQuad = (progress: number) => progress * progress;
// easeOutCubic: smooth Apple-style settle for iOS push/pop.
const easeOutCubic = (progress: number) => 1 - (1 - progress) ** 3;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const buildVerticalTransform = (y: number) => `translate3d(0px, ${y}px, 0px)`;
const buildIosTransform = (xPercent: number, y: number, scale = 1) =>
  scale === 1
    ? `translate3d(${xPercent}%, ${y}px, 0px)`
    : `translate3d(${xPercent}%, ${y}px, 0px) scale(${scale})`;

const clearLayerStyles = (element: HTMLElement | null) => {
  if (!element) return;
  element.style.removeProperty('transform');
  element.style.removeProperty('opacity');
  element.style.removeProperty('box-shadow');
};

export function PageTransition({
  render,
  getRouteOrder,
  getTransitionVariant,
  scrollContainerRef,
}: PageTransitionProps) {
  const location = useLocation();
  const currentLayerRef = useRef<HTMLDivElement>(null);
  const exitingLayerRef = useRef<HTMLDivElement>(null);
  const exitScrollOffsetRef = useRef(0);
  const enterScrollOffsetRef = useRef(0);
  const scrollPositionsRef = useRef(new Map<string, number>());

  const [state, setState] = useState(() => initialPageState(location));
  const { layers, transition } = state;
  const isAnimating = transition !== null;
  const shownLocation = currentLayer(state).location;

  const resolveScrollContainer = useCallback(() => {
    if (scrollContainerRef?.current) return scrollContainerRef.current;
    if (typeof document === 'undefined') return null;
    return document.scrollingElement as HTMLElement | null;
  }, [scrollContainerRef]);

  // Follow the router. This also runs while a transition is in flight, so the latest path always
  // wins: the running animation is stopped by its effect cleanup and a new one starts.
  useLayoutEffect(() => {
    if (shownLocation.pathname === location.pathname) return;

    // Hash edits share the key `default`, so the path is part of the scroll key.
    const scrollKey = ({ key, pathname }: Location) => `${key}:${pathname}`;
    const exitScrollOffset = resolveScrollContainer()?.scrollTop ?? 0;
    exitScrollOffsetRef.current = exitScrollOffset;
    scrollPositionsRef.current.set(scrollKey(shownLocation), exitScrollOffset);
    enterScrollOffsetRef.current = scrollPositionsRef.current.get(scrollKey(location)) ?? 0;

    const next = {
      direction: resolveDirection(
        getRouteOrder?.(shownLocation.pathname) ?? null,
        getRouteOrder?.(location.pathname) ?? null
      ),
      variant: getTransitionVariant?.(shownLocation.pathname, location.pathname) ?? 'vertical',
    };
    setState((previous) => beginTransition(previous, location, next));
  }, [location, shownLocation, getRouteOrder, getTransitionVariant, resolveScrollContainer]);

  // Animate, then settle. Every path out of this effect settles or is replaced by a newer
  // transition; none may leave the exiting layer behind.
  useLayoutEffect(() => {
    if (!transition) return;

    const settle = () => setState((previous) => settleTransition(previous, transition));
    const currentLayerEl = currentLayerRef.current;
    const exitingLayerEl = exitingLayerRef.current;
    if (!currentLayerEl) {
      settle();
      return;
    }
    const transitionVariant = transition.variant;

    clearLayerStyles(currentLayerEl);
    clearLayerStyles(exitingLayerEl);

    const scrollContainer = resolveScrollContainer();
    const exitScrollOffset = exitScrollOffsetRef.current;
    const enterScrollOffset = enterScrollOffsetRef.current;
    if (scrollContainer && exitScrollOffset !== enterScrollOffset) {
      scrollContainer.scrollTo({ top: enterScrollOffset, left: 0, behavior: 'auto' });
    }

    const isForward = transition.direction === 'forward';
    const enterFromY = isForward ? VERTICAL_ENTER_DISTANCE : -VERTICAL_ENTER_DISTANCE;
    const exitToY = isForward ? -VERTICAL_EXIT_DISTANCE : VERTICAL_EXIT_DISTANCE;
    const exitBaseY = enterScrollOffset - exitScrollOffset;
    const reduceMotion = prefersReducedMotion();
    const activeAnimations: AnimationPlaybackControlsWithThen[] = [];
    if (reduceMotion) {
      // Accessibility: skip spatial motion entirely, fall back to a quick crossfade.
      if (exitingLayerEl) {
        exitingLayerEl.style.transform =
          transitionVariant === 'ios'
            ? buildIosTransform(0, exitBaseY)
            : buildVerticalTransform(exitBaseY);
        activeAnimations.push(
          animate(
            exitingLayerEl,
            { opacity: [1, 0] },
            { duration: REDUCED_MOTION_DURATION, ease: easeOutCubic }
          )
        );
      }
      currentLayerEl.style.opacity = '0';
      activeAnimations.push(
        animate(
          currentLayerEl,
          { opacity: [0, 1] },
          { duration: REDUCED_MOTION_DURATION, ease: easeOutCubic }
        )
      );
    } else if (transitionVariant === 'ios') {
      const exitToXPercent = isForward
        ? IOS_EXIT_TO_X_PERCENT_FORWARD
        : IOS_EXIT_TO_X_PERCENT_BACKWARD;
      const enterFromXPercent = isForward
        ? IOS_ENTER_FROM_X_PERCENT
        : IOS_ENTER_FROM_X_PERCENT_BACKWARD;

      // Background layer (the one being pushed back / coming forward from behind) gets
      // scale + opacity dim to read as "behind". Top layer is the one sliding fully on/off.
      const exitScaleTo = isForward ? IOS_BACKGROUND_SCALE : 1;
      const exitOpacityTo = isForward ? IOS_BACKGROUND_OPACITY : 1;
      const enterScaleFrom = isForward ? 1 : IOS_BACKGROUND_SCALE;
      const enterOpacityFrom = isForward ? 1 : IOS_BACKGROUND_OPACITY;

      if (exitingLayerEl) {
        exitingLayerEl.style.transform = buildIosTransform(0, exitBaseY, 1);
        exitingLayerEl.style.opacity = '1';
      }

      currentLayerEl.style.transform = buildIosTransform(enterFromXPercent, 0, enterScaleFrom);
      currentLayerEl.style.opacity = String(enterOpacityFrom);

      // Shadow sits on whichever layer is visually in front of the other during the slide.
      const topLayerEl = isForward ? currentLayerEl : exitingLayerEl;
      if (topLayerEl) {
        topLayerEl.style.boxShadow = IOS_SHADOW_VALUE;
      }

      if (exitingLayerEl) {
        activeAnimations.push(
          animate(
            exitingLayerEl,
            {
              transform: [
                buildIosTransform(0, exitBaseY, 1),
                buildIosTransform(exitToXPercent, exitBaseY, exitScaleTo),
              ],
              opacity: [1, exitOpacityTo],
            },
            {
              duration: IOS_TRANSITION_DURATION,
              ease: easeOutCubic,
            }
          )
        );
      }

      activeAnimations.push(
        animate(
          currentLayerEl,
          {
            transform: [
              buildIosTransform(enterFromXPercent, 0, enterScaleFrom),
              buildIosTransform(0, 0, 1),
            ],
            opacity: [enterOpacityFrom, 1],
          },
          {
            duration: IOS_TRANSITION_DURATION,
            ease: easeOutCubic,
          }
        )
      );
    } else {
      // Vertical: split timing — exit leaves quickly (accelerate), enter settles slowly (decelerate).
      if (exitingLayerEl) {
        exitingLayerEl.style.transform = buildVerticalTransform(exitBaseY);
        activeAnimations.push(
          animate(
            exitingLayerEl,
            {
              transform: [
                buildVerticalTransform(exitBaseY),
                buildVerticalTransform(exitBaseY + exitToY),
              ],
              opacity: [1, 0],
            },
            {
              duration: VERTICAL_EXIT_DURATION,
              ease: easeInQuad,
            }
          )
        );
      }

      currentLayerEl.style.transform = buildVerticalTransform(enterFromY);
      currentLayerEl.style.opacity = '0';
      activeAnimations.push(
        animate(
          currentLayerEl,
          {
            transform: [buildVerticalTransform(enterFromY), buildVerticalTransform(0)],
            opacity: [0, 1],
          },
          {
            duration: VERTICAL_ENTER_DURATION,
            ease: easeOutQuart,
          }
        )
      );
    }

    let replaced = false;
    const finish = () => {
      if (!replaced) settle();
    };
    void Promise.allSettled(activeAnimations.map((animation) => animation.finished)).then(finish);
    // `finished` may never settle (throttled background tab, detached element).
    const watchdog = window.setTimeout(
      finish,
      Math.max(IOS_TRANSITION_DURATION, VERTICAL_ENTER_DURATION) * 1000 + SETTLE_GRACE_MS
    );

    return () => {
      replaced = true;
      window.clearTimeout(watchdog);
      activeAnimations.forEach((animation) => animation.stop());
      // stop() writes the current frame inline; a settled page must carry no transform.
      clearLayerStyles(currentLayerEl);
      clearLayerStyles(exitingLayerEl);
    };
  }, [transition, resolveScrollContainer]);

  return (
    <div className={`page-transition${isAnimating ? ' page-transition--animating' : ''}`}>
      {layers.map((layer) => (
        <div
          key={layer.id}
          className={
            layer.status === 'exiting'
              ? 'page-transition__layer page-transition__layer--exit'
              : 'page-transition__layer'
          }
          aria-hidden={layer.status !== 'current'}
          inert={layer.status !== 'current'}
          ref={layer.status === 'exiting' ? exitingLayerRef : currentLayerRef}
        >
          <PageTransitionLayerContext.Provider
            value={{
              ...PAGE_TRANSITION_LAYER_CONTEXT_VALUES[layer.status],
              isAnimating,
            }}
          >
            {render(layer.location)}
          </PageTransitionLayerContext.Provider>
        </div>
      ))}
    </div>
  );
}
