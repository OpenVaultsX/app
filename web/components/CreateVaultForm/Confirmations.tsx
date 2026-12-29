'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Steps from '@/ui/Steps/Steps';

import type { Confirmation } from './useConfirmations';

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

/** What the wallet will ask, in order (ui/Steps); the same list shows how far a creation has come. */
const Confirmations: React.FC<Props> = ({ steps, done, halted, seed, hype }) => {
  const t = useTranslations('CreateVault.confirm');
  const state = (i: number) =>
    done === undefined || i > done ? undefined : i < done ? 'done' : halted ? 'halted' : 'now';

  return (
    <Steps
      steps={steps.map((step, i) => ({
        key: step,
        state: state(i),
        title: t(`${step}.title`),
        note: t(`${step}.note`, { seed, hype }),
      }))}
    />
  );
};

export default Confirmations;
