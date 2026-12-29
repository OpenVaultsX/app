'use client';

import React from 'react';
import clsx from 'clsx';

import DotBar, { type Tone } from '@/ui/DotBar/DotBar';

import styles from './Range.module.scss';

type Props = {
  id: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  /** The value in words: what a screen reader says instead of the bare number. */
  text: string;
  /** Only where no <label> names it. */
  label?: string;
  tone?: Tone;
  /** Values named under the bar; a click goes to them. */
  marks?: readonly { value: number; text: string }[];
  /** Nothing to set (an amount with no room above its minimum): the bar is faded and the marks do nothing. */
  disabled?: boolean;
  className?: string;
  /** A picture standing on the bar that shares its scale: the handle runs through both. */
  children?: React.ReactNode;
};

/** The site's dot-matrix bar as a slider: filled up to a handle that a finger can hold. */
const Range: React.FC<Props> = ({
  id,
  value,
  min,
  max,
  step,
  onChange,
  text,
  label,
  tone,
  marks,
  disabled,
  className,
  children,
}) => {
  const at = (point: number) => (max > min ? Math.min(1, Math.max(0, (point - min) / (max - min))) : 0);

  return (
    <div className={clsx(styles.range, disabled && styles.disabled, className)}>
      <div className={clsx(styles.track, children && styles.tall)}>
        {children}
        {/* The slider itself says the value. */}
        <div
          className={styles.dots}
          aria-hidden="true"
        >
          <DotBar
            value={at(value)}
            max={1}
            rows={4}
            tone={tone}
            label=""
            text=""
          />
        </div>
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={text}
          onChange={(event) => onChange(event.target.valueAsNumber)}
        />
      </div>
      {marks ? (
        // The keyboard and screen readers have the slider for this.
        <div
          className={styles.marks}
          aria-hidden="true"
        >
          {marks.map((mark) => (
            <button
              key={mark.value}
              type="button"
              tabIndex={-1}
              disabled={disabled}
              className={clsx(mark.value === value && styles.on)}
              style={{ '--at': at(mark.value) } as React.CSSProperties}
              onClick={() => onChange(mark.value)}
            >
              {mark.text}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export default Range;
