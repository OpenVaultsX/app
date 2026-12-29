'use client';

import React, { useEffect, useRef } from 'react';

import { applyInkStep, DEFAULT_TONES, inkArt, type InkShape } from '@/lib/art/inkArt';
import { paintInkSheet } from '@/lib/art/inkPaint';
import { requestSheet } from '@/lib/art/inkSheets';
import { prefersReducedMotion } from '@/lib/utils/motion';

import styles from './Hero.module.scss';

type Ink = { colors: string[]; points: ArrayLike<number>[] };

function paint(canvas: HTMLCanvasElement, ink: Ink) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(canvas.clientWidth * dpr);
  const height = Math.round(canvas.clientHeight * dpr);
  // Nothing to paint while its screen is hidden; the resize when it shows again brings it back here.
  if (!width || !height) return;
  canvas.width = width;
  canvas.height = height;
  const css = getComputedStyle(canvas);
  paintInkSheet(canvas, ink.colors, ink.points, {
    paper: css.getPropertyValue('--ink-paper').trim() || DEFAULT_TONES.paper,
    indigo: css.getPropertyValue('--ink-indigo').trim() || DEFAULT_TONES.indigo,
  });
  canvas.dataset.shown = '';
}

/**
 * The art of a vault that does not exist yet, from the address it will have. With `grown` (0 to 1) only that much of
 * the marbling is done, and the rest falls drop by drop as it rises: the creation, drawn by the vault's own ink.
 */
const InkPanel: React.FC<{ seed: string | undefined; grown?: number }> = ({ seed, grown }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ink = useRef<Ink | null>(null);
  const growing = useRef<{ seed: string; at: number; shapes: InkShape[] } | null>(null);
  const whole = grown === undefined;

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const resized = new ResizeObserver(() => ink.current && paint(c, ink.current));
    resized.observe(c);
    return () => resized.disconnect();
  }, []);

  useEffect(() => {
    if (!seed || !whole) return;
    let cancelled = false;
    void requestSheet(seed, null).then((sheet) => {
      if (cancelled || !canvas.current) return;
      ink.current = { colors: sheet.colors, points: sheet.base };
      paint(canvas.current, ink.current);
    });
    return () => {
      cancelled = true;
    };
  }, [seed, whole]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !seed || grown === undefined) return;
    if (growing.current?.seed !== seed) growing.current = { seed, at: 0, shapes: [] };
    const now = growing.current;
    const { steps } = inkArt(seed, null);
    const goal = Math.round(grown * steps.length);
    let frame = 0;
    const grow = () => {
      // Fast at first, then slower, about a second in all; at once for those who asked for less motion.
      const some = prefersReducedMotion() ? goal - now.at : Math.ceil((goal - now.at) / 16);
      for (let i = 0; i < some; i++) applyInkStep(now.shapes, steps[now.at++]);
      ink.current = {
        colors: now.shapes.map((shape) => shape.color),
        points: now.shapes.map((shape) => shape.points),
      };
      paint(c, ink.current);
      if (now.at < goal) frame = requestAnimationFrame(grow);
    };
    frame = requestAnimationFrame(grow);
    return () => cancelAnimationFrame(frame);
  }, [seed, grown]);

  return (
    <canvas
      ref={canvas}
      className={styles.ink}
      aria-hidden="true"
    />
  );
};

export default InkPanel;
