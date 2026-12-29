'use client';

import React, { useId } from 'react';

import Range from '@/ui/Range/Range';

import styles from './Block.module.scss';

type Props = Omit<React.ComponentProps<typeof Range>, 'id' | 'label' | 'className'> & {
  /** Where the form can send the leader; otherwise one of its own. */
  id?: string;
  label: string;
  /** What it does to the leader's year, beside its name. */
  effect?: React.ReactNode;
  /** What the picture on the slider shows. */
  over?: React.ReactNode;
  /** What it means at this value. */
  note?: React.ReactNode;
};

/** One setting on a slider: its name, what it is set to, the slider, and what that means. */
const Tune: React.FC<Props> = ({ id, label, effect, over, note, ...range }) => {
  const own = useId();
  return (
    <div className={styles.tune}>
      <div className={styles.named}>
        <label htmlFor={id ?? own}>{label}</label>
        {effect}
        <output htmlFor={id ?? own}>{range.text}</output>
      </div>
      {over ? <p className={styles.over}>{over}</p> : null}
      <Range
        id={id ?? own}
        {...range}
      />
      {note ? <p className={styles.note}>{note}</p> : null}
    </div>
  );
};

export default Tune;
