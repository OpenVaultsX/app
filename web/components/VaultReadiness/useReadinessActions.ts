'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BaseError, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';

import { isUserRejection } from '@/lib/contracts/rejection';
import type { VaultContract } from '@/lib/vaults/contract';
import { useApplyReferral } from '@/lib/hooks/useApplyReferral';
import { bigBlocksKey, setBigBlocks } from '@/lib/hooks/useBigBlocks';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { ReadinessStep } from '@/lib/hooks/useVaultReadiness';
import { nextSetupStep } from '@/lib/vaults/setupSteps';

/**
 * The setup list's actions: activate, the referral code, and back to normal blocks, with what each is doing and its
 * error. The steps themselves come from lib/hooks/useVaultReadiness.
 */
export function useReadinessActions(vault: Address, details: VaultContract, steps: ReadinessStep[], isLeader: boolean) {
  const ts = useTranslations('Setup');
  const actions = useVaultActions(vault);
  const queryClient = useQueryClient();
  const { ensureAccepted } = useTermsAcceptance();
  // Once the API key generated in this browser is live on Hyperliquid, it sets the platform referral code (signed by
  // the key, not the wallet): once per visit by itself, and from the step's button (useApplyReferral). A refusal is
  // shown, not skipped; a record Hyperliquid will not change (N/A) closes the step as not applicable.
  const referralOpen = steps.some((step) => step.key === 'referral' && !step.done);
  const referral = useApplyReferral(vault, details.state.agent, steps, isLeader);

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
      if (!isUserRejection(cause)) setBlocksError(message || ts('referralUnknown'));
    } finally {
      setBlocksBusy(false);
      await queryClient.invalidateQueries({ queryKey: bigBlocksKey(address) });
    }
  };

  const next = nextSetupStep(steps);
  return {
    next,
    keyHere: referral.keyHere,
    /** The step whose signature is being asked for, if any. */
    signing:
      actions.pending && next?.key === 'activate'
        ? ('activate' as const)
        : blocksBusy && next?.key === 'bigBlocksOff'
          ? ('bigBlocksOff' as const)
          : null,
    activating: actions.pending,
    blocksBusy,
    settling: referral.settling,
    actionError: actions.error,
    blocksError,
    /** The referral's error while its step is open; '' when Hyperliquid gave no reason. */
    referralError: referral.error !== null && referralOpen ? referral.error : null,
    activate: () => actions.activate(),
    switchBack: () => void switchBack(),
    applyReferral: async () => {
      if (await ensureAccepted()) await referral.apply();
    },
    keyReady: referral.reset,
  };
}
