'use client';

import React from 'react';
import clsx from 'clsx';
import { formatUnits, parseUnits } from 'viem';

import styles from './AmountSlider.module.scss';

type Props = {
  /** The amount as typed in the number field next to it (decimal string). */
  value: string;
  onChange: (value: string) => void;
  /** Bounds in base units; the slider is disabled when there is nothing above `min`. */
  max: bigint;
  min?: bigint;
  decimals: number;
  /** Decimals the slider rounds to (USDC to cents: 2; shares: 4). Max always writes the exact maximum. */
  precision: number;
  /** Accessible name of the range and the text of the last stop ("Max"). */
  label: string;
  maxLabel: string;
};

const STEPS = 1000;
const STOPS = [0.25, 0.5, 0.75] as const;

const parse = (value: string, decimals: number) => {
  try {
    return value ? parseUnits(value, decimals) : 0n;
  } catch {
    return 0n;
  }
};

/** A slider under an amount field, kept in sync with it: 0 (or `min`) to `max`, with 25%, 50%, 75% and Max stops. */
const AmountSlider: React.FC<Props> = ({ value, onChange, max, min = 0n, decimals, precision, label, maxLabel }) => {
  const span = max - min;
  const disabled = span <= 0n;
  const amount = parse(value, decimals);
  const position = disabled
    ? 0
    : Number((((amount < min ? min : amount > max ? max : amount) - min) * BigInt(STEPS)) / span) / STEPS;
  const unit = 10n ** BigInt(Math.max(0, decimals - precision));

  const write = (fraction: number) => {
    if (disabled) return;
    if (fraction >= 1) return onChange(formatUnits(max, decimals));
    const raw = min + (span * BigInt(Math.round(fraction * STEPS))) / BigInt(STEPS);
    const rounded = (raw / unit) * unit;
    onChange(formatUnits(rounded < min ? min : rounded, decimals));
  };

  return (
    <div className={clsx(styles.slider, disabled && styles.disabled)}>
      <div
        className={styles.track}
        style={{ '--fill': position } as React.CSSProperties}
      >
        <input
          type="range"
          min={0}
          max={STEPS}
          step={1}
          value={Math.round(position * STEPS)}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => write(event.target.valueAsNumber / STEPS)}
        />
      </div>
      <div className={styles.stops}>
        {[...STOPS, 1].map((stop) => (
          <button
            key={stop}
            type="button"
            disabled={disabled}
            className={clsx(styles.stop, !disabled && Math.abs(position - stop) < 0.0005 && styles.stopOn)}
            style={{ left: `${stop * 100}%` }}
            onClick={() => write(stop)}
          >
            {stop === 1 ? maxLabel : `${stop * 100}%`}
          </button>
        ))}
      </div>
    </div>
  );
};

export default AmountSlider;
