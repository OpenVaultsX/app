import React, { useEffect, useRef, useState } from 'react';

import { flowAt, INK_FIELD, INK_INDIGO, INK_PAPER, inkReturn, type FlowSheet, type InkTones } from '@/lib/art/inkArt';
import { requestSheet, settledSheet } from '@/lib/art/inkSheets';

import styles from './VaultArt.module.scss';

type Props = { address: string; monthReturn: number | null; tones: InkTones };

/** The flow redraws at this rate: the water moves slowly, and a list shows several cards at once. */
const FLOW_FPS = 20;

/** Paints the sheet to cover the canvas, like background-size: cover, in the theme's tones: the paper and the indigo
 *  swapped for its background and text colours. */
function paint(canvas: HTMLCanvasElement, colors: string[], points: ArrayLike<number>[], tones: InkTones) {
  const { paper, indigo } = tones;
  const tone = (color: string) => (color === INK_PAPER ? paper : color === INK_INDIGO ? indigo : color);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const scale = Math.max(width, height) / INK_FIELD;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, (width - INK_FIELD * scale) / 2, (height - INK_FIELD * scale) / 2);
  points.forEach((p, s) => {
    ctx.fillStyle = tone(colors[s]);
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.closePath();
    ctx.fill();
  });
}

/**
 * The "floating ink" look of a vault's art (lib/art/inkArt.ts) on a canvas. A card coming near the screen asks the
 * workers for its settled sheet (lib/art/inkSheets.ts) and fades it in once it lands; it never marbles before the
 * visitor's eyes. Then the water keeps turning slowly, redrawn at FLOW_FPS only while the card is on screen and the tab
 * is visible; under prefers-reduced-motion the sheet stays still. The return is rounded (inkReturn), so a small move of
 * the figure keeps the sheet. Far from the screen the canvas is dropped (the paper colour stays) and the sheet comes
 * back from the cache when the card does.
 */
const InkArt: React.FC<Props> = ({ address, monthReturn, tones }) => {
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
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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

  return (
    <div
      ref={root}
      className={styles.art}
      style={{ background: tones.paper }}
      aria-hidden="true"
    >
      {live ? (
        <canvas
          ref={canvasRef}
          className={styles.ink}
        />
      ) : null}
    </div>
  );
};

export default InkArt;
