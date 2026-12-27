import React from 'react';
import clsx from 'clsx';

import styles from './Sparkline.module.scss';

const WIDTH = 120;
const HEIGHT = 36;

/** A series as a small line, green if it ends above where it started. Values are drawn evenly spaced, or at their
 *  `times` when given (same length; a sparse-then-dense history keeps its time scale). `area` fills under the line;
 *  `className` sizes it (it stretches to the box). */
const Sparkline: React.FC<{ values: number[]; times?: number[]; className?: string; area?: boolean }> = ({
  values,
  times,
  className,
  area,
}) => {
  if (values.length < 2) return <span className={clsx(styles.placeholder, className)} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const y = (value: number) => (max === min ? HEIGHT / 2 : HEIGHT - 2 - ((value - min) / (max - min)) * (HEIGHT - 4));
  const t0 = times?.[0] ?? 0;
  const span = times && times.length === values.length ? times[times.length - 1] - t0 : 0;
  const x = (i: number) => (span > 0 ? (times![i] - t0) / span : i / (values.length - 1)) * WIDTH;
  const path = values.map((value, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join('');
  const up = values.at(-1)! >= values[0];

  return (
    <svg
      className={clsx(styles.spark, up ? styles.up : styles.down, className)}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {area ? (
        <path
          className={styles.area}
          d={`${path}L${WIDTH},${HEIGHT}L0,${HEIGHT}Z`}
        />
      ) : null}
      <line
        x1="0"
        x2={WIDTH}
        y1={y(values[0])}
        y2={y(values[0])}
        className={styles.base}
      />
      <path d={path} />
    </svg>
  );
};

export default Sparkline;
