'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { BaseError, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';

import { studioHref } from '@/components/Studio/tabs';
import { Link } from '@/i18n/routing';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { loadAgentKey } from '@/lib/hyperliquid/agentKey';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { bigBlocksKey, setBigBlocks } from '@/lib/hooks/useBigBlocks';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { accountKeys } from '@/lib/vaults/sources/account';
import type { ReadinessStep } from '@/lib/hooks/useVaultReadiness';
import { nextSetupStep } from '@/lib/vaults/setupSteps';
import Button, { buttonClass } from '@/ui/Button/Button';

import SetupSteps from './SetupSteps';
import styles from './VaultReadiness.module.scss';

type Props = { vault: Address; details: VaultDetails; steps: ReadinessStep[]; isLeader: boolean; compact?: boolean };

/**
 * "Finish setting up your vault": the whole setup list (setupSteps, read from the chain and Hyperliquid, so it is the
 * same after a reload) with the next step named first and, when it needs the leader, its button.
 */
const VaultReadiness: React.FC<Props> = ({ vault, details, steps, isLeader, compact = false }) => {
  const t = useTranslations('Readiness');
  const ts = useTranslations('Setup');
  const actions = useVaultActions(vault);
  const queryClient = useQueryClient();
  const { ensureAccepted } = useTermsAcceptance();
  // Once the API key generated in this browser is live on Hyperliquid, it sets the platform referral code (signed by
  // the key, not the wallet): once per visit by itself, and from the step's button. A refusal is shown, not skipped.
  const keyLive = steps.some((step) => step.key === 'key' && step.done);
  const referralOpen = steps.some((step) => step.key === 'referral' && !step.done);
  const [referralBusy, setReferralBusy] = useState(false);
  const [referralError, setReferralError] = useState<string | null>(null);
  // Read in an effect: the key lives in this browser's storage, which the server render does not have.
  const [keyHere, setKeyHere] = useState(false);
  useEffect(() => {
    const key = isLeader ? loadAgentKey(vault) : null;
    setKeyHere(Boolean(key && key.address.toLowerCase() === details.state.agent.toLowerCase()));
  }, [isLeader, vault, details.state.agent]);
  const setReferral = useCallback(
    async (attempts: number) => {
      const key = loadAgentKey(vault);
      if (!key) return;
      setReferralBusy(true);
      const result = await applyReferral(key, attempts);
      setReferralBusy(false);
      setReferralError(result.ok ? null : result.reason || ts('referralUnknown'));
      await queryClient.invalidateQueries({ queryKey: accountKeys.referral(vault) });
    },
    [vault, queryClient, ts],
  );
  const referralTried = useRef(false);
  useEffect(() => {
    if (!isLeader || !keyLive || !referralOpen || !keyHere || referralTried.current) return;
    referralTried.current = true;
    void setReferral(3);
  }, [isLeader, keyLive, referralOpen, keyHere, setReferral]);

  // Back to normal blocks: the leader's wallet signs Hyperliquid's evmUserModify itself (no fee, no transaction).
  const config = useConfig();
  const { address } = useAccount();
  const [blocksBusy, setBlocksBusy] = useState(false);
  const [blocksError, setBlocksError] = useState<string | null>(null);
  const switchBack = async () => {
    if (!address || !(await ensureAccepted())) return;
    setBlocksBusy(true);
    setBlocksError(null);
    try {
      await setBigBlocks(config, address, false);
    } catch (cause) {
      const message = cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : '';
      if (!/reject|denied|cancel/i.test(message)) setBlocksError(message || ts('referralUnknown'));
    } finally {
      setBlocksBusy(false);
      await queryClient.invalidateQueries({ queryKey: bigBlocksKey(address) });
    }
  };

  const next = nextSetupStep(steps);
  const activateButton =
    next?.key === 'bigBlocksOff' && isLeader ? (
      <Button
        size="small"
        theme="secondary"
        loading={blocksBusy}
        onClick={() => void switchBack()}
      >
        {ts('switchBack')}
      </Button>
    ) : next?.key === 'activate' && isLeader ? (
      <Button
        size="small"
        loading={actions.pending}
        onClick={() => actions.activate()}
      >
        {t('activate')}
      </Button>
    ) : next?.key === 'referral' && isLeader ? (
      keyHere ? (
        <Button
          size="small"
          theme="secondary"
          loading={referralBusy}
          onClick={async () => {
            if (await ensureAccepted()) await setReferral(1);
          }}
        >
          {ts('setReferral')}
        </Button>
      ) : (
        <span>{ts('referralOtherBrowser')}</span>
      )
    ) : next?.key === 'key' && next.wallet && isLeader ? (
      <Link
        href={studioHref(vault, 'settings')}
        className={buttonClass({ size: 'small', theme: 'secondary' })}
      >
        {ts('openSettings')}
      </Link>
    ) : null;

  return (
    <div
      className={clsx(styles.box, compact && styles.compact)}
      role="region"
      aria-label={ts('title')}
    >
      <strong>{ts('title')}</strong>
      {next ? <p className={styles.next}>{ts('banner', { step: ts(`steps.${next.key}`) })}</p> : null}
      <SetupSteps
        steps={steps}
        signing={
          actions.pending && next?.key === 'activate'
            ? 'activate'
            : blocksBusy && next?.key === 'bigBlocksOff'
              ? 'bigBlocksOff'
              : null
        }
        action={activateButton}
      />
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
      {blocksError ? <p className={styles.error}>{ts('bigBlocksOffFailed', { reason: blocksError })}</p> : null}
      {referralError && referralOpen ? (
        <p className={styles.error}>{ts('referralFailed', { reason: referralError })}</p>
      ) : null}
      {details.state.emergency ? <p className={styles.error}>{t('stopped')}</p> : null}
    </div>
  );
};

export default VaultReadiness;
