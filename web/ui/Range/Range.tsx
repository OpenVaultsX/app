'use client';

import React from 'react';
import clsx from 'clsx';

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
  className?: string;
};

/** A slider with a thumb a finger can hold and the track filled up to it. What the value means is said beside it. */
const Range: React.FC<Props> = ({ id, value, min, max, step, onChange, text, label, className }) => (
  <input
    id={id}
    type="range"
    className={clsx(styles.range, className)}
    min={min}
    max={max}
    step={step}
    value={value}
    aria-label={label}
    aria-valuetext={text}
    style={{ '--fill': max > min ? (value - min) / (max - min) : 0 } as React.CSSProperties}
    onChange={(event) => onChange(event.target.valueAsNumber)}
  />
);

export default Range;
