'use client';

import React from 'react';
import clsx from 'clsx';

import styles from './Block.module.scss';

type Props = {
  /** The radio group it belongs to. */
  name: string;
  checked: boolean;
  onPick: () => void;
  title: React.ReactNode;
  /** Beside the title: how much of something the answer is. */
  meter?: React.ReactNode;
  note: React.ReactNode;
  /** A last line that sets the choices apart; `warn` when it is a price to pay. */
  last?: React.ReactNode;
  warn?: boolean;
  disabled?: boolean;
};

/** One of a few answers as a card: the whole card is the radio button. */
const Choice: React.FC<Props> = ({ name, checked, onPick, title, meter, note, last, warn, disabled }) => (
  <label className={styles.choice}>
    <input
      type="radio"
      name={name}
      checked={checked}
      disabled={disabled}
      onChange={onPick}
      // A click on the chosen one changes nothing, so onChange stays silent; the own list opens again by it.
      onClick={checked ? onPick : undefined}
    />
    <b>
      {title}
      {meter}
    </b>
    <span>{note}</span>
    {last ? <small className={clsx(warn && styles.warn)}>{last}</small> : null}
  </label>
);

/** The answers to one question, side by side. */
export const Choices: React.FC<{ label: string; wide?: boolean; children: React.ReactNode }> = ({
  label,
  wide,
  children,
}) => (
  <div
    role="radiogroup"
    aria-label={label}
    className={clsx(styles.choices, wide && styles.wide)}
  >
    {children}
  </div>
);

export default Choice;
