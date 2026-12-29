'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { nextSetupStep, type SetupKey, type SetupStep } from '@/lib/vaults/setupSteps';
import Steps from '@/ui/Steps/Steps';

import styles from './VaultReadiness.module.scss';

type Props = {
  steps: readonly SetupStep[];
  /** The step whose wallet prompt is open right now. */
  signing?: SetupKey | null;
  /** Shown under the current step (its button, if the page has one). */
  action?: React.ReactNode;
};

/**
 * The numbered setup list (ui/Steps `checklist`): every step with done / needs your signature / in progress, and under
 * the current one what it is for. The same list on the create form and on the new vault's pages, so the leader always
 * sees what is left.
 */
const SetupSteps: React.FC<Props> = ({ steps, signing = null, action }) => {
  const t = useTranslations('Setup');
  const current = nextSetupStep(steps);
  const status = (step: SetupStep) => {
    if (step.done) return t('status.done');
    if (step !== current) return step.wallet ? t('status.laterSign') : t('status.laterWait');
    if (signing === step.key) return t('status.signing');
    return step.wallet ? t('status.sign') : t('status.wait');
  };
  const why = (step: SetupStep) => (step.key === 'key' && step.wallet ? t('why.keyMissing') : t(`why.${step.key}`));

  return (
    <Steps
      variant="checklist"
      live
      steps={steps.map((step) => {
        const now = step === current;
        return {
          key: step.key,
          state: step.done ? 'done' : now ? 'now' : 'later',
          busy: now && (!step.wallet || signing === step.key),
          title: t(`steps.${step.key}`),
          status: status(step),
          children: (
            <>
              {now ? <p className={styles.why}>{why(step)}</p> : null}
              {step.closed ? <p className={styles.why}>{t(`closed.${step.closed}`)}</p> : null}
              {now && action ? <div className={styles.act}>{action}</div> : null}
            </>
          ),
        };
      })}
    />
  );
};

export default SetupSteps;
