'use client';

import React, { useId } from 'react';

import Range from './Range';
import styles from './Range.module.scss';

type Props = {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  /** After the figure: "%" by default, or a word ("days"). */
  unit?: string;
};

const decimals = (step: number) => Math.max(0, -Math.floor(Math.log10(step)));

/** A setting in a bordered field: its name, the value large and editable, and the slider (ui/Range) under them. */
const RangeField: React.FC<Props> = ({ label, value, onChange, min, max, step, unit = '%' }) => {
  const id = useId();
  const safe = Number.isFinite(value) ? value : min;
  const set = (next: number) => onChange(Number(Math.min(max, Math.max(min, next)).toFixed(decimals(step))));

  return (
    <div className={styles.field}>
      <div className={styles.top}>
        <label
          htmlFor={id}
          className={styles.label}
        >
          {label}
        </label>
        <span className={styles.value}>
          <input
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step={step}
            value={Number.isFinite(value) ? value : ''}
            aria-label={label}
            onChange={(event) => onChange(event.target.valueAsNumber)}
            onBlur={() => set(safe)}
            // Wide enough for the largest value, so a deposit in thousands fits as well as a percentage.
            style={{ width: `${Math.max(4.2, String(max).length + 1)}ch` }}
          />
          {unit.length > 1 ? <span className={styles.unitWord}>{unit}</span> : unit}
        </span>
      </div>
      <Range
        id={id}
        value={safe}
        min={min}
        max={max}
        step={step}
        text={`${safe}${unit.length > 1 ? ` ${unit}` : unit}`}
        onChange={set}
      />
    </div>
  );
};

export default RangeField;
