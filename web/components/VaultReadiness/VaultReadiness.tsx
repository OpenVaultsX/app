'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { studioHref } from '@/components/Studio/tabs';
import { Link } from '@/i18n/routing';
import type { VaultContract } from '@/lib/vaults/contract';
import type { ReadinessStep } from '@/lib/hooks/useVaultReadiness';
import Button from '@/ui/Button/Button';

import DraftSetup from '@/components/DraftSetup/DraftSetup';
import KeyHere from '@/components/KeyHere/KeyHere';

import SetupSteps from './SetupSteps';
import { useReadinessActions } from './useReadinessActions';
import styles from './VaultReadiness.module.scss';

type Props = {
  vault: Address;
  details: VaultContract;
  steps: ReadinessStep[];
  isLeader: boolean;
  compact?: boolean;
  /** Inside a card that has its own title and says what is left. */
  bare?: boolean;
};

/**
 * "Finish setting up your vault": the whole setup list (setupSteps, read from the chain and Hyperliquid, so it is the
 * same after a reload) with the next step named first and, when it needs the leader, its button.
 */
const VaultReadiness: React.FC<Props> = ({ vault, details, steps, isLeader, compact = false, bare = false }) => {
  const t = useTranslations('Readiness');
  const ts = useTranslations('Setup');
  const vm = useReadinessActions(vault, details, steps, isLeader);
  const { next, keyHere } = vm;
  const activateButton =
    next?.key === 'bigBlocksOff' && isLeader ? (
      <Button
        size="small"
        theme="secondary"
        loading={vm.blocksBusy}
        onClick={vm.switchBack}
      >
        {ts('switchBack')}
      </Button>
    ) : next?.key === 'start' && isLeader ? (
      // The draft's batches left and the start, ticked from the chain.
      <DraftSetup
        vault={vault}
        leader={details.state.leader}
      />
    ) : next?.key === 'activate' && isLeader ? (
      <Button
        size="small"
        loading={vm.activating}
        onClick={vm.activate}
      >
        {t('activate')}
      </Button>
    ) : next?.key === 'referral' && isLeader ? (
      keyHere ? (
        <Button
          size="small"
          theme="secondary"
          loading={vm.settling}
          onClick={vm.applyReferral}
        >
          {ts('setReferral')}
        </Button>
      ) : null
    ) : null;

  return (
    <div
      className={clsx(bare ? styles.bare : styles.box, compact && styles.compact)}
      role={bare ? undefined : 'region'}
      aria-label={bare ? undefined : ts('title')}
    >
      {bare ? null : <strong>{ts('title')}</strong>}
      {next && !bare ? <p className={styles.next}>{ts('banner', { step: ts(`steps.${next.key}`) })}</p> : null}
      <SetupSteps
        steps={steps}
        signing={vm.signing}
        action={activateButton}
      />
      {bare && keyHere ? (
        <p className={styles.key}>
          {t('keyHere')} <Link href={studioHref(vault, 'settings')}>{t('exportKey')}</Link>
        </p>
      ) : null}
      {isLeader &&
      !details.state.emergency &&
      ((next?.key === 'referral' && !keyHere) || (next?.key === 'key' && next.wallet)) ? (
        <KeyHere
          vault={vault}
          agent={details.state.agent}
          onReady={vm.keyReady}
        />
      ) : null}
      {vm.actionError ? <p className={styles.error}>{vm.actionError}</p> : null}
      {vm.blocksError ? <p className={styles.error}>{ts('bigBlocksOffFailed', { reason: vm.blocksError })}</p> : null}
      {vm.referralError !== null ? (
        <p className={styles.error}>{ts('referralFailed', { reason: vm.referralError || ts('referralUnknown') })}</p>
      ) : null}
      {details.state.emergency ? <p className={styles.error}>{t('stopped')}</p> : null}
    </div>
  );
};

export default VaultReadiness;
