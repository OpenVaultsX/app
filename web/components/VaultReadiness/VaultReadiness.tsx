'use client';

import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { VaultDetails } from '@/lib/hooks/useVault';
import { loadAgentKey } from '@/lib/hyperliquid/agentKey';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { ReadinessStep } from '@/lib/hooks/useVaultReadiness';
import Button from '@/ui/Button/Button';
import Spinner from '@/ui/Spinner/Spinner';

import styles from './VaultReadiness.module.scss';

type Props = { vault: Address; details: VaultDetails; steps: ReadinessStep[]; isLeader: boolean; compact?: boolean };

/** "Getting your vault ready": each step with its live state, instead of order errors right after creation. */
const VaultReadiness: React.FC<Props> = ({ vault, details, steps, isLeader, compact = false }) => {
  const t = useTranslations('Readiness');
  const actions = useVaultActions(vault);
  const current = steps.find((step) => !step.done)?.key;
  // Once the API key generated in this browser is live on Hyperliquid, it sets the platform referral code (signed by
  // the key, not the wallet). Best effort, once per visit; the API key card has a button for it too.
  const keyLive = steps.some((step) => step.key === 'key' && step.done);
  const referralTried = useRef(false);
  useEffect(() => {
    if (!isLeader || !keyLive || referralTried.current) return;
    const key = loadAgentKey(vault);
    if (!key || key.address.toLowerCase() !== details.state.agent.toLowerCase()) return;
    referralTried.current = true;
    void applyReferral(key, 3);
  }, [isLeader, keyLive, vault, details.state.agent]);

  return (
    <div className={clsx(styles.box, compact && styles.compact)}>
      <strong>{t('title')}</strong>
      <ol className={styles.steps}>
        {steps.map((step) => (
          <li
            key={step.key}
            className={clsx(step.done ? styles.done : step.key === current ? styles.now : styles.later)}
          >
            {step.key === current && !step.done ? (
              <Spinner className={styles.dot} />
            ) : (
              <span
                className={styles.dot}
                aria-hidden="true"
              />
            )}
            <span>
              {t(`steps.${step.key}`)}
              {step.key === current ? (
                <em>
                  {' '}
                  — {step.key === 'key' && /^0x0+$/.test(details.state.agent) ? t('noKey') : t(`waiting.${step.key}`)}
                </em>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {current === 'activated' && isLeader ? (
        <Button
          fullwidth
          loading={actions.pending}
          onClick={() => actions.activate()}
        >
          {t('activate')}
        </Button>
      ) : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
      {details.state.emergency ? <p className={styles.error}>{t('stopped')}</p> : null}
    </div>
  );
};

export default VaultReadiness;
