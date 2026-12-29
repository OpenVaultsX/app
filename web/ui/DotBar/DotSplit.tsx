'use client';

import React from 'react';

import { rowsHeight } from './cells';
import styles from './DotBar.module.scss';
import { useDots } from './useDots';

type Props = {
  /** From left to right: how big a part is and the custom property that holds its colour. */
  parts: readonly { value: number; colour: string }[];
  rows?: number;
};

/** The dot-matrix bar cut into parts by their size. The parts are said in words beside it. */
const DotSplit: React.FC<Props> = ({ parts, rows = 4 }) => {
  const whole = parts.reduce((sum, part) => sum + part.value, 0);
  const { box, canvas } = useDots(rows, (dots, cols, colour) => {
    let done = 0;
    let from = 0;
    for (const part of parts) {
      done += part.value;
      const to = Math.round((done / whole) * cols);
      dots.ctx.fillStyle = colour(part.colour);
      for (let col = from; col < to; col++) dots.fill(col, 0, rows);
      from = to;
    }
  });
  return (
    <span
      ref={box}
      className={styles.bar}
      style={{ minHeight: rowsHeight(rows) }}
      aria-hidden="true"
    >
      <canvas ref={canvas} />
    </span>
  );
};

export default DotSplit;
