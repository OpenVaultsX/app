'use client';

import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';

import { prefersReducedMotion } from '@/lib/utils/motion';

import styles from './DotBar.module.scss';

type Tone = 'accent' | 'up' | 'down' | 'warn' | 'muted' | 'current';

type Props = {
  /** Value and the value of a full bar; the bar clamps to 0..max. */
  value: number;
  max: number;
  /** What the bar measures and the value in words, for screen readers. */
  label: string;
  text: string;
  tone?: Tone;
  /** Rows of cells; `steps` fixes the column count (a short meter) instead of filling the width. */
  rows?: number;
  steps?: number;
  className?: string;
};

const CELL = 3;
const GAP = 1;

/**
 * A dot-matrix meter: rows of small square cells, filled from the left in the tone's colour, the rest of the grid
 * faint, the leading cells brightest. Cells land on whole device pixels. It fills in once when it first scrolls into
 * view (drawn full at once under reduced motion).
 */
const DotBar: React.FC<Props> = ({ value, max, label, text, tone = 'accent', rows = 3, steps, className }) => {
  const root = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const height = rows * (CELL + GAP) - GAP;

  useEffect(() => {
    const el = root.current;
    const c = canvas.current;
    if (!el || !c) return;
    let frame = 0;
    let shown = false;
    const geometry = () => {
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      const cell = Math.max(2, Math.round(CELL * dpr));
      const gap = Math.max(1, Math.round(GAP * dpr));
      const width = steps ? steps * (cell + gap) - gap : Math.floor(el.clientWidth * dpr);
      const cols = steps ?? Math.max(1, Math.floor((width + gap) / (cell + gap)));
      const on = ratio <= 0 ? 0 : Math.max(1, Math.round(ratio * cols));
      return { dpr, cell, gap, cols, on };
    };
    const draw = (lit: number) => {
      const g = geometry();
      const w = g.cols * (g.cell + g.gap) - g.gap;
      const h = rows * (g.cell + g.gap) - g.gap;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
        c.style.width = `${w / g.dpr}px`;
        c.style.height = `${h / g.dpr}px`;
      }
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const lead = steps ? 0 : lit >= 8 ? 2 : 1;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = getComputedStyle(el).color;
      for (let i = 0; i < g.cols; i++) {
        ctx.globalAlpha = i < lit ? (i >= lit - lead ? 1 : steps ? 0.92 : 0.6) : steps ? 0.26 : 0.14;
        for (let r = 0; r < rows; r++) ctx.fillRect(i * (g.cell + g.gap), r * (g.cell + g.gap), g.cell, g.cell);
      }
      ctx.globalAlpha = 1;
    };
    const fill = () => {
      const target = geometry().on;
      if (prefersReducedMotion()) return draw(target);
      const start = performance.now();
      const ms = Math.min(560, 260 + target * 6);
      const step = (t: number) => {
        const p = Math.min(1, (t - start) / ms);
        draw(Math.round(target * (1 - Math.pow(1 - p, 3))));
        if (p < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    draw(0);
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || shown) return;
      shown = true;
      seen.disconnect();
      fill();
    });
    seen.observe(el);
    const resized = new ResizeObserver(() => shown && draw(geometry().on));
    resized.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      resized.disconnect();
    };
  }, [ratio, rows, steps, tone]);

  return (
    <span
      ref={root}
      className={clsx(styles.bar, styles[tone], steps && styles.fixed, className)}
      style={{ height }}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.max(0, Math.min(max, value))}
      aria-valuetext={text}
      aria-label={label}
    >
      <canvas
        ref={canvas}
        aria-hidden="true"
      />
    </span>
  );
};

export default DotBar;
