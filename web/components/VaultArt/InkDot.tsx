'use client';

import React from 'react';
import clsx from 'clsx';

import { useInkDot } from './useInkDot';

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
  const canvas = useInkDot(seed, monthReturn);

  return (
    <canvas
      ref={canvas}
      className={clsx(styles.dot, className)}
      aria-hidden="true"
    />
  );
};

export default InkDot;
