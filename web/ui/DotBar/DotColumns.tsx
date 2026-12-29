'use client';

import React from 'react';
import clsx from 'clsx';

import { rowsHeight, type Dots } from './cells';
import styles from './DotBar.module.scss';
import { useDots } from './useDots';

/** A run of cells in one column, from one row down to another (0 at the top), in a theme colour at an opacity. */
export type DotSegment = { from: number; to: number; colour: string; alpha?: number };

type Props = {
  rows: number;
  /** The segments of every column, given how many columns the width holds; drawn in order, so a later segment paints
   *  over an earlier one. */
  columns: (count: number) => readonly (readonly DotSegment[])[];
  className?: string;
  /** Laid over the dots (figures of a scale), positioned by the composition. */
  children?: React.ReactNode;
};

/** A chart in the site's dots: a column of cells for every step along its width, each lit as its segments say. The
 *  figures it means are said beside it, in text. */
const DotColumns: React.FC<Props> = ({ rows, columns, className, children }) => {
  const { box, canvas } = useDots(rows, (dots: Dots, count, colour) => {
    columns(count).forEach((segments, col) => {
      for (const { from, to, colour: property, alpha = 1 } of segments) {
        dots.ctx.fillStyle = colour(property);
        dots.ctx.globalAlpha = alpha;
        dots.fill(col, from, to);
      }
    });
  });
  return (
    <span
      ref={box}
      className={clsx(styles.columns, className)}
      style={{ minHeight: rowsHeight(rows) }}
      aria-hidden="true"
    >
      <canvas ref={canvas} />
      {children}
    </span>
  );
};

export default DotColumns;
