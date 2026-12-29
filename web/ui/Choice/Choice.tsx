'use client';

import React from 'react';
import clsx from 'clsx';

import styles from './Choice.module.scss';

/** `card`: an answer with a note, the whole card the radio button (the create form). `row`: a word in a segmented
 *  strip (a card's format, a look). */
export type ChoiceVariant = 'card' | 'row';

type Props = {
  /** The radio group it belongs to. */
  name: string;
  checked: boolean;
  onPick: () => void;
  title: React.ReactNode;
  variant?: ChoiceVariant;
  /** Beside the title: how much of something the answer is (a ui/DotBar). */
  meter?: React.ReactNode;
  note?: React.ReactNode;
  /** A last line that sets the choices apart; `warn` when it is a price to pay. */
  last?: React.ReactNode;
  warn?: boolean;
  disabled?: boolean;
};

/** One of a few answers; the whole of it is the radio button. */
const Choice: React.FC<Props> = ({
  name,
  checked,
  onPick,
  title,
  variant = 'card',
  meter,
  note,
  last,
  warn,
  disabled,
}) => {
  const input = (
    <input
      type="radio"
      name={name}
      checked={checked}
      disabled={disabled}
      onChange={onPick}
      // A click on the chosen one changes nothing, so onChange stays silent; the own list opens again by it.
      onClick={checked ? onPick : undefined}
    />
  );
  if (variant === 'row') {
    return (
      <label className={clsx(styles.row, checked && styles.on)}>
        {input}
        {title}
      </label>
    );
  }
  return (
    <label className={styles.choice}>
      {input}
      <b>
        {title}
        {meter}
      </b>
      {note ? <span>{note}</span> : null}
      {last ? <small className={clsx(warn && styles.warn)}>{last}</small> : null}
    </label>
  );
};

/** The answers to one question: cards side by side (`wide` for two larger ones), or words in one strip (`row`). */
export const Choices: React.FC<{
  label: string;
  variant?: ChoiceVariant;
  wide?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ label, variant = 'card', wide, className, children }) => (
  <div
    role="radiogroup"
    aria-label={label}
    className={clsx(variant === 'row' ? styles.rows : [styles.choices, wide && styles.wide], className)}
  >
    {children}
  </div>
);

export default Choice;
