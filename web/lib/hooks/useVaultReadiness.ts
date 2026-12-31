'use client';

import { useQuery } from '@tanstack/react-query';
import { zeroAddress, type Address } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { chain, deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { useBigBlocks } from '@/lib/hooks/useBigBlocks';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { referralEnabled, useReferral } from '@/lib/hooks/useReferral';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { nextSetupStep, readinessPending, setupSteps, tradeReady, type SetupStep } from '@/lib/vaults/setupSteps';

export type ReadinessStep = SetupStep;

/**
 * Where a vault's setup stands, from the chain and Hyperliquid (so a reload shows the same thing): the full list of
 * setupSteps with the steps before creation done, the seed arriving on Hyperliquid and, in API-key mode, activation
 * (the first deposit does it too), the API key registered there and the platform referral code set on the account
 * (optional: `tradeReady` does not wait for it). Polls until everything is done. `loading` stays true until every
 * fact a step depends on has answered (setupSteps `readinessPending`), so the list never shows a partial state.
 */
export function useVaultReadiness(vault: Address, details: VaultDetails | null) {
  const strict = details?.state.mode === TradingMode.Strict;
  const agent = details?.state.agent ?? zeroAddress;
  const core = useCoreAccount(vault);
  const activated = Boolean(details?.state.activated);

  const localAgent = useReadContract({
    address: deployment?.localCore,
    abi: localCoreAbi,
    functionName: 'agentOf',
    args: [vault],
    chainId: chain.id,
    query: {
      enabled: Boolean(details) && isLocal && !strict && Boolean(deployment?.localCore),
      refetchInterval: (query) => (sameAddress(query.state.data, agent) && agent !== zeroAddress ? false : 3_000),
    },
  });
  const liveAgents = useQuery({
    queryKey: ['extra-agents', vault],
    enabled: Boolean(details) && !isLocal && !strict && agent !== zeroAddress,
    refetchInterval: (query) => (query.state.data?.some((a) => sameAddress(a.address, agent)) ? 60_000 : 5_000),
    queryFn: () => getInfoClient().extraAgents({ user: vault }),
  });

  const referral = useReferral(vault, Boolean(details) && !strict);
  // A public vault of a factory with drafts waits for its leader's start; an earlier factory's has no `draft()`.
  const draft = useVaultDraft(details && strict ? vault : undefined);
  // The leader's own wallet only: while it is still on big blocks (a long market list at creation), the list offers
  // the switch back to normal blocks as an optional last step.
  const { address } = useAccount();
  const leaderHere = Boolean(details) && sameAddress(address, details?.state.leader);
  const bigBlocks = useBigBlocks(leaderHere ? address : undefined);

  const settled = (q: { isSuccess: boolean; isError: boolean }) => q.isSuccess || q.isError;
  const pending = readinessPending({
    details: Boolean(details),
    strict,
    activated,
    hasAgent: agent !== zeroAddress,
    local: isLocal && Boolean(deployment?.localCore),
    referralOn: referralEnabled,
    // Nobody reads the wallet's block type on the devnet (useBigBlocks), so nothing waits for it there.
    leaderHere: leaderHere && !isLocal,
    settled: {
      account: settled(core),
      localAgent: settled(localAgent),
      liveAgents: settled(liveAgents),
      referral: settled(referral),
      bigBlocks: settled(bigBlocks),
      draft: !draft.loading,
    },
  });
  if (!details || pending)
    return { ready: false, tradeReady: false, steps: [] as ReadinessStep[], next: null, loading: true, referral };
  const keyLive = strict
    ? true
    : isLocal
      ? sameAddress(localAgent.data, agent) && agent !== zeroAddress
      : Boolean(liveAgents.data?.some((a) => sameAddress(a.address, agent)));
  const steps = setupSteps({
    strict,
    created: true,
    funded: (core.data?.accountValue ?? 0) > 0,
    activated,
    hasAgent: agent !== zeroAddress,
    keyLive,
    referral: !strict && referralEnabled && referral.isSuccess ? referral.data : undefined,
    bigBlocksOn: leaderHere ? bigBlocks.data : undefined,
    started: strict && draft.known ? !draft.draft : undefined,
  });
  const next = nextSetupStep(steps);
  return { ready: next === null, tradeReady: tradeReady(steps), steps, next, loading: false, referral };
}
