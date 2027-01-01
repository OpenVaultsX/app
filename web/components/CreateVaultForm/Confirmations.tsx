'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Steps from '@/ui/Steps/Steps';

import { confirmationLines, type Confirmation } from '@/lib/create/confirmations';

type Props = {
  steps: readonly Confirmation[];
  /** A public vault's draft batches after the creation, by their number of markets: `markets` is a line for each. */
  batches?: readonly number[];
  /** How many markets the creation itself lists, when the batches take the rest. */
  created?: number;
  /** How many lines are done, once the creation has begun. */
  done?: number;
  /** The creation stands still at the next one. */
  halted?: boolean;
  /** What the notes say is sent. */
  seed: string;
  hype: string;
};

/** What the wallet will ask, in order (ui/Steps); the same list shows how far a creation has come. */
const Confirmations: React.FC<Props> = ({ steps, batches = [], created, done, halted, seed, hype }) => {
  const t = useTranslations('CreateVault.confirm');
  const state = (i: number) =>
    done === undefined || i > done ? undefined : i < done ? 'done' : halted ? 'halted' : 'now';

  return (
    <Steps
      steps={confirmationLines(steps, batches).map((line, i) => ({
        key: line.step === 'markets' ? `markets-${line.batch}` : line.step,
        state: state(i),
        title:
          line.step === 'markets'
            ? t('markets.title', { n: line.batch + 1, total: batches.length })
            : t(`${line.step}.title`),
        note:
          line.step === 'markets'
            ? t('markets.note', { count: line.count })
            : line.step === 'create' && created !== undefined && batches.length
              ? t('create.noteWith', { seed, hype, count: created })
              : t(`${line.step}.note`, { seed, hype }),
      }))}
    />
  );
};

export default Confirmations;
