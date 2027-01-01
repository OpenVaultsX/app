import { useEffect, useRef } from 'react';

import { DEFAULT_TONES, inkReturn } from '@/lib/art/inkArt';
import { paintInkSheet } from '@/lib/art/inkPaint';
import { requestSheet } from '@/lib/art/inkSheets';

/** The disc's canvas, painted once with the settled sheet in the theme's paper and indigo. */
export function useInkDot(seed: string, monthReturn: number | null) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const level = inkReturn(monthReturn);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let cancelled = false;
    void requestSheet(seed, level).then((sheet) => {
      if (cancelled || !c.isConnected) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = c.getBoundingClientRect();
      c.width = Math.max(1, Math.round(rect.width * dpr));
      c.height = Math.max(1, Math.round(rect.height * dpr));
      const css = getComputedStyle(c);
      const paper = css.getPropertyValue('--ink-paper').trim() || DEFAULT_TONES.paper;
      const indigo = css.getPropertyValue('--ink-indigo').trim() || DEFAULT_TONES.indigo;
      paintInkSheet(c, sheet.colors, sheet.base, { paper, indigo });
    });
    return () => {
      cancelled = true;
    };
  }, [seed, level]);

  return canvas;
}
