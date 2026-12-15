import React from 'react';
import clsx from 'clsx';

import styles from './Sparkline.module.scss';

const WIDTH = 120;
const HEIGHT = 36;

/** A series as a small line, green if it ends above where it started. Values are drawn evenly spaced. */
const Sparkline: React.FC<{ values: number[] }> = ({ values }) => {
  if (values.length < 2) return <span className={styles.placeholder} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const y = (value: number) => (max === min ? HEIGHT / 2 : HEIGHT - 2 - ((value - min) / (max - min)) * (HEIGHT - 4));
  const x = (i: number) => (i / (values.length - 1)) * WIDTH;
  const path = values.map((value, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join('');
  const up = values.at(-1)! >= values[0];

  return (
    <svg
      className={clsx(styles.spark, up ? styles.up : styles.down)}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
    >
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
