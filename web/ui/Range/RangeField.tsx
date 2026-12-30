'use client';

import React, { useId, useState } from 'react';

import { NUMBER_LOCALE } from '@/lib/utils/format';

import Range from './Range';
import styles from './Range.module.scss';

type Props = {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  /** After the figure: "%" by default, or a word ("days"). Nothing when `format` writes the unit itself. */
  unit?: string;
  /** The figure as shown while it is not being edited (lib/utils/format: "$10,000", "$65.20"); the step's own
   *  decimals in the site's locale by default. The field takes plain digits while it is edited. */
  format?: (value: number) => string;
};

const decimals = (step: number) => Math.max(0, -Math.floor(Math.log10(step)));

/** A setting in a bordered field: its name, the value large and editable, and the slider (ui/Range) under them. */
const RangeField: React.FC<Props> = ({ label, value, onChange, min, max, step, unit = '%', format }) => {
  const id = useId();
  // While the field is edited it shows what was typed; otherwise the value, formatted. A text field: a number field
  // writes the decimal mark of the browser's locale ("65,2"), the rest of the site writes the site's.
  const [typed, setTyped] = useState<string | null>(null);
  const safe = Number.isFinite(value) ? value : min;
  const digits = decimals(step);
  const show = (figure: number) =>
    format ? format(figure) : figure.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: digits });
  const set = (next: number) => onChange(Number(Math.min(max, Math.max(min, next)).toFixed(digits)));
  const unitWord = unit.length > 1 ? ` ${unit}` : unit;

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
            type="text"
            inputMode="decimal"
            value={typed ?? (Number.isFinite(value) ? show(value) : '')}
            aria-label={label}
            onFocus={() => setTyped(Number.isFinite(value) ? String(value) : '')}
            onChange={(event) => {
              setTyped(event.target.value);
              // Digits as typed or pasted from the page: "$10,000" reads as 10000.
              const digits = event.target.value.replace(/[$,\s]/g, '');
              onChange(digits === '' ? NaN : Number(digits));
            }}
            onBlur={() => {
              setTyped(null);
              set(safe);
            }}
            // Wide enough for the largest value, so a deposit in thousands fits as well as a percentage.
            style={{ width: `${Math.max(4.2, Math.max(show(max).length, String(max).length) + 1)}ch` }}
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
        text={`${show(safe)}${unitWord}`}
        onChange={set}
      />
    </div>
  );
};

export default RangeField;
