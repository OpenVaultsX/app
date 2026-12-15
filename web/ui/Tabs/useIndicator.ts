'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * A highlight that slides to the selected tab instead of jumping: measures the selected button inside `container`
 * and returns the style for an absolutely positioned indicator. No transition on the first paint.
 */
export function useIndicator<T extends HTMLElement>(selected: string) {
  const container = useRef<T>(null);
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 });
  const placed = useRef(false);

  useLayoutEffect(() => {
    const place = () => {
      const node = container.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!node) return setStyle({ opacity: 0 });
      setStyle({
        opacity: 1,
        width: node.offsetWidth,
        height: node.offsetHeight,
        transform: `translate(${node.offsetLeft}px, ${node.offsetTop}px)`,
        transition: placed.current ? undefined : 'none',
      });
      placed.current = true;
    };
    place();
    const observer = new ResizeObserver(place);
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, [selected]);

  return { container, style };
}

/** A short tap on phones that support it (Android browsers; iOS Safari ignores it). */
export function haptic() {
  try {
    navigator.vibrate?.(8);
  } catch {
    // No vibration API.
  }
}
