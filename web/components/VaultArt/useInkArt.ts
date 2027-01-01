import { useEffect, useRef, useState } from 'react';

import { flowAt, inkReturn, type FlowSheet, type InkTones } from '@/lib/art/inkArt';
import { paintInkSheet as paint } from '@/lib/art/inkPaint';
import { requestSheet, settledSheet } from '@/lib/art/inkSheets';
import { prefersReducedMotion } from '@/lib/utils/motion';

/** The flow redraws at this rate: the water moves slowly, and a list shows several cards at once. */
const FLOW_FPS = 20;

/**
 * The ink art's canvas: whether the card is near enough the screen to hold one, its settled sheet from the workers
 * and the slow flow drawn on it (see InkArt).
 */
export function useInkArt(address: string, monthReturn: number | null, tones: InkTones) {
  const root = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  const onScreen = useRef(false);
  const sheetRef = useRef<FlowSheet | null>(null);
  const startRef = useRef(0);
  const tonesRef = useRef(tones);
  const dirty = useRef(true);
  const drawRef = useRef<(() => void) | null>(null);
  const level = inkReturn(monthReturn);

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    // Asked for well before it shows, so the sheet is usually there when the card scrolls in.
    const near = new IntersectionObserver(([entry]) => entry.isIntersecting && setLive(true), { rootMargin: '600px' });
    const far = new IntersectionObserver(([entry]) => !entry.isIntersecting && setLive(false), {
      rootMargin: '1400px',
    });
    const seen = new IntersectionObserver(([entry]) => {
      onScreen.current = entry.isIntersecting;
    });
    near.observe(node);
    far.observe(node);
    seen.observe(node);
    return () => {
      near.disconnect();
      far.disconnect();
      seen.disconnect();
    };
  }, []);

  // The canvas: sized to its box, painted whenever something changed and, with motion allowed, at FLOW_FPS on screen.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!live || !canvas) return;
    const still = prefersReducedMotion();
    let moving: Float32Array[] = [];
    let movingFor: FlowSheet | null = null;
    const draw = () => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      if (movingFor !== sheet) {
        moving = sheet.base.map((base) => new Float32Array(base.length));
        movingFor = sheet;
      }
      // At t = 0 the flow is the settled sheet itself.
      flowAt(sheet, still ? 0 : (performance.now() - startRef.current) / 1000, moving);
      paint(canvas, sheet.colors, moving, tonesRef.current);
      dirty.current = false;
    };
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      draw();
    };
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    drawRef.current = draw;
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      const due = !still && onScreen.current && !document.hidden && now - last >= 1000 / FLOW_FPS;
      if (dirty.current || due) {
        last = now;
        draw();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      drawRef.current = null;
    };
  }, [live]);

  // The sheet: from the cache at once, else from the workers, faded in when it lands.
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const show = (sheet: FlowSheet, instant: boolean) => {
      sheetRef.current = sheet;
      startRef.current = performance.now();
      drawRef.current?.();
      const canvas = canvasRef.current;
      if (canvas && canvas.dataset.shown === undefined) {
        if (instant) canvas.dataset.instant = '';
        canvas.dataset.shown = '';
      }
    };
    const cached = settledSheet(address, level);
    if (cached) show(cached, true);
    else
      void requestSheet(address, level).then((sheet) => {
        if (!cancelled) show(sheet, false);
      });
    return () => {
      cancelled = true;
    };
  }, [live, address, level]);

  // A new theme repaints the same sheet in its colours.
  useEffect(() => {
    tonesRef.current = tones;
    dirty.current = true;
  }, [tones]);

  return { root, canvasRef, live };
}
