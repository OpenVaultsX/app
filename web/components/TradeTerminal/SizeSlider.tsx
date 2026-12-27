'use client';

import React from 'react';
import clsx from 'clsx';

import styles from './PositionDialogs.module.scss';

const TICKS = [0, 25, 50, 75, 100];

type Props = {
  /** 0–100. */
  pct: number;
  onPct: (pct: number) => void;
  label: string;
};

/** A 0–100 % slider with stops at every quarter and a % box, both ways in sync (as the order ticket's). */
const SizeSlider: React.FC<Props> = ({ pct, onPct, label }) => (
  <div className={styles.slider}>
    <div className={styles.track}>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={Math.round(pct)}
        aria-label={label}
        style={{ '--fill': `${pct}%` } as React.CSSProperties}
        onChange={(event) => onPct(Number(event.target.value))}
      />
      <div
        className={styles.ticks}
        aria-hidden="true"
      >
        {TICKS.map((tick) => (
          <button
            key={tick}
            type="button"
            tabIndex={-1}
            className={clsx(styles.tick, pct >= tick && styles.tickOn)}
            style={{ left: `${tick}%` }}
            onClick={() => onPct(tick)}
          />
        ))}
      </div>
    </div>
    <label className={styles.pctBox}>
      <input
        type="number"
        min={0}
        max={100}
        value={Math.round(pct)}
        aria-label={label}
        onChange={(event) => onPct(Math.min(100, Math.max(0, Number(event.target.value) || 0)))}
      />
      <span>%</span>
    </label>
  </div>
);

export default SizeSlider;
