'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import type { Confirmation } from './useConfirmations';
import styles from './Review.module.scss';

type Props = {
  steps: readonly Confirmation[];
  /** How many of them are done, once the creation has begun. */
  done?: number;
  /** The creation stands still at the next one. */
  halted?: boolean;
  /** What the notes say is sent. */
  seed: string;
  hype: string;
};

/** What the wallet will ask, in order; the same list shows how far a creation has come. */
const Confirmations: React.FC<Props> = ({ steps, done, halted, seed, hype }) => {
  const t = useTranslations('CreateVault.confirm');
  const state = (i: number) =>
    done === undefined || i > done ? undefined : i < done ? 'done' : halted ? 'halted' : 'now';

  return (
    <ol className={styles.steps}>
      {steps.map((step, i) => (
        <li
          key={step}
          data-state={state(i)}
          aria-current={state(i) === 'now' ? 'step' : undefined}
        >
          <span aria-hidden="true">{state(i) === 'done' ? '✓' : state(i) === 'halted' ? '!' : i + 1}</span>
          <div>
            <b>{t(`${step}.title`)}</b>
            <small>{t(`${step}.note`, { seed, hype })}</small>
          </div>
        </li>
      ))}
    </ol>
  );
};

export default Confirmations;
