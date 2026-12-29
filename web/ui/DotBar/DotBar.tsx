'use client';

import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';

import { cellsOf, dotCanvas, rowsHeight } from './cells';
import styles from './DotBar.module.scss';

export type Tone = 'accent' | 'up' | 'down' | 'warn' | 'muted' | 'current';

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

/**
 * A dot-matrix meter: rows of small square cells, filled from the left in the tone's colour, the rest of the grid
 * faint, the leading cells brightest. Cells land on whole device pixels. Drawn at its value straight away.
 */
const DotBar: React.FC<Props> = ({ value, max, label, text, tone = 'accent', rows = 3, steps, className }) => {
  const root = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;

  useEffect(() => {
    const el = root.current;
    const c = canvas.current;
    if (!el || !c) return;
    // Drawn at its value at once: no fill animation (it replayed whenever a list re-rendered or scrolled).
    const draw = () => {
      const cells = cellsOf(el.clientWidth, steps);
      const dots = dotCanvas(c, cells, rows);
      if (!dots) return;
      const lit = ratio <= 0 ? 0 : Math.max(1, Math.round(ratio * cells.cols));
      const lead = steps ? 0 : lit >= 8 ? 2 : 1;
      dots.ctx.fillStyle = getComputedStyle(el).color;
      for (let i = 0; i < cells.cols; i++) {
        dots.ctx.globalAlpha = i < lit ? (i >= lit - lead ? 1 : steps ? 0.92 : 0.6) : steps ? 0.26 : 0.14;
        dots.fill(i, 0, rows);
      }
    };
    draw();
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    return () => resized.disconnect();
  }, [ratio, rows, steps, tone]);

  return (
    <span
      ref={root}
      className={clsx(styles.bar, styles[tone], steps && styles.fixed, className)}
      style={{ minHeight: rowsHeight(rows) }}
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
