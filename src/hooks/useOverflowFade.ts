import { useEffect, useState, type RefObject } from 'react';

/**
 * lgb: which sides of a horizontal strip continue out of view. Spread the result on the scroller
 * and style it with the `overflow-fade` mixin, so a cut label reads as "scroll" and not as broken.
 */
export function useOverflowFade(ref: RefObject<HTMLElement | null>, contentKey: unknown) {
  const [overflow, setOverflow] = useState({ start: false, end: false });

  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const update = () => {
      const start = strip.scrollLeft > 1;
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setOverflow((previous) =>
        previous.start === start && previous.end === end ? previous : { start, end }
      );
    };
    update();
    strip.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [ref, contentKey]);

  return {
    'data-fade-start': overflow.start ? '' : undefined,
    'data-fade-end': overflow.end ? '' : undefined,
  };
}
