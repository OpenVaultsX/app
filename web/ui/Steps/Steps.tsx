import React from 'react';
import clsx from 'clsx';

import CheckIcon from '@/ui/CheckIcon/CheckIcon';
import Spinner from '@/ui/Spinner/Spinner';

import styles from './Steps.module.scss';

/** Where a step stands: done, the one now, stopped at (`halted`), or still to come. Nothing when the list is only a
 *  plan (the numbered list before anything began). */
export type StepState = 'done' | 'now' | 'halted' | 'later';

export type Step = {
  key: string;
  state?: StepState;
  title: React.ReactNode;
  /** `numbered`: the small line under the title. */
  note?: React.ReactNode;
  /** `checklist`: where it stands, in a few words at the right of the line. */
  status?: React.ReactNode;
  /** `checklist`: the step is being done this moment, a spinner for its dot. */
  busy?: boolean;
  /** `checklist`: under the line (why it matters, its button). */
  children?: React.ReactNode;
};

type Props = {
  steps: readonly Step[];
  /** `numbered`: a number in a ring, a tick once done (what a wallet will ask). `checklist`: a dot that fills, the
   *  step's number, name and status on one line (a vault's setup). */
  variant?: 'numbered' | 'checklist';
  live?: boolean;
  className?: string;
};

/** The one list of steps: what is to be done in order, and how far it has come. */
const Steps: React.FC<Props> = ({ steps, variant = 'numbered', live, className }) => (
  <ol
    className={clsx(variant === 'numbered' ? styles.steps : styles.checklist, className)}
    aria-live={live ? 'polite' : undefined}
  >
    {steps.map((step, i) =>
      variant === 'numbered' ? (
        <li
          key={step.key}
          data-state={step.state}
          aria-current={step.state === 'now' ? 'step' : undefined}
        >
          <span aria-hidden="true">
            {step.state === 'done' ? <CheckIcon /> : step.state === 'halted' ? '!' : i + 1}
          </span>
          <div>
            <b>{step.title}</b>
            {step.note ? <small>{step.note}</small> : null}
          </div>
        </li>
      ) : (
        <li
          key={step.key}
          className={clsx(step.state === 'done' ? styles.done : step.state === 'now' ? styles.now : styles.later)}
          aria-current={step.state === 'now' ? 'step' : undefined}
        >
          {step.busy ? (
            <Spinner className={styles.dot} />
          ) : (
            <span
              className={styles.dot}
              aria-hidden="true"
            />
          )}
          <div className={styles.body}>
            <span className={styles.line}>
              <span className={styles.num}>{i + 1}</span>
              <span>{step.title}</span>
              {step.status ? <em className={styles.state}>{step.status}</em> : null}
            </span>
            {step.children}
          </div>
        </li>
      ),
    )}
  </ol>
);

export default Steps;
