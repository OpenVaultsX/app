'use client';

import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';

import { DEFAULT_TONES, inkReturn } from '@/lib/art/inkArt';
import { paintInkSheet } from '@/lib/art/inkPaint';
import { requestSheet } from '@/lib/art/inkSheets';

import styles from './VaultArt.module.scss';

type Props = {
  /** Seed of the sheet: a vault address, or `leader:<address>` for a leader's own mark (the same on every vault). */
  seed: string;
  monthReturn: number | null;
  className?: string;
};

/**
 * A vault's ink as a small still disc (lists, the sidebar, avatars): the settled sheet from the workers, painted once
 * in the theme's paper and indigo (--ink-paper, --ink-indigo on the app shell). No flow: many show at once.
 */
const InkDot: React.FC<Props> = ({ seed, monthReturn, className }) => {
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

  return (
    <canvas
      ref={canvas}
      className={clsx(styles.dot, className)}
      aria-hidden="true"
    />
  );
};

export default InkDot;
