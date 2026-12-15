'use client';

import React, { useId, type ReactNode } from 'react';
import clsx from 'clsx';

import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from './Slider.module.scss';

type Props = {
  label: ReactNode;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  /** Labelled stops under the track. */
  marks?: number[];
  unit?: string;
  hint?: ReactNode;
  error?: string;
  /** A small live picture of what the value means. */
  children?: ReactNode;
  /** Shows the value in an input box, for values typed as often as dragged (an amount of money). */
  boxed?: boolean;
};

const decimals = (step: number) => Math.max(0, -Math.floor(Math.log10(step)));

/**
 * A setting as a slider: the value large and editable, a track filled up to it, labelled stops, and an
 * illustration of its effect underneath.
 */
const Slider: React.FC<Props> = ({
  label,
  value,
  onChange,
  min,
  max,
  step,
  marks,
  unit = '%',
  hint,
  error,
  children,
  boxed,
}) => {
  const id = useId();
  const safe = Number.isFinite(value) ? value : min;
  const fill = ((Math.min(max, Math.max(min, safe)) - min) / (max - min)) * 100;
  const set = (next: number) => onChange(Number(Math.min(max, Math.max(min, next)).toFixed(decimals(step))));

  return (
    <div className={clsx(styles.field, error && styles.invalid)}>
      <div className={styles.top}>
        <span className={styles.labelRow}>
          <label
            htmlFor={id}
            className={styles.label}
          >
            {label}
          </label>
          {hint ? <InfoTip label={typeof label === 'string' ? label : '?'}>{hint}</InfoTip> : null}
        </span>
        <span className={clsx(styles.value, boxed && styles.boxed)}>
          <input
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step={step}
            value={Number.isFinite(value) ? value : ''}
            aria-label={typeof label === 'string' ? label : undefined}
            onChange={(event) => onChange(event.target.valueAsNumber)}
            onBlur={() => set(safe)}
            // Wide enough for the largest value, so a deposit in thousands fits as well as a percentage.
            style={{ width: `${Math.max(4.2, String(max).length + 1)}ch` }}
          />
          {unit.length > 1 ? <span className={styles.unitWord}>{unit}</span> : unit}
        </span>
      </div>

      <div
        className={styles.track}
        style={{ '--fill': fill / 100 } as React.CSSProperties}
      >
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={safe}
          onChange={(event) => set(event.target.valueAsNumber)}
        />
      </div>

      {marks ? (
        <div className={styles.marks}>
          {marks.map((mark) => (
            <button
              key={mark}
              type="button"
              className={clsx(styles.mark, mark === safe && styles.markOn)}
              style={{ left: `${((mark - min) / (max - min)) * 100}%` }}
              onClick={() => set(mark)}
            >
              {mark}
              {unit}
            </button>
          ))}
        </div>
      ) : null}

      {children ? <div className={styles.picture}>{children}</div> : null}
      {error ? <span className={styles.error}>{error}</span> : null}
    </div>
  );
};

export default Slider;
