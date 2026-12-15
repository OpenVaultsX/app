'use client';

import { useQuery } from '@tanstack/react-query';
import { zeroAddress, type Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain, deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { TradingMode } from '@/lib/types/vault';

export type ReadinessStep = { key: 'activated' | 'funded' | 'key'; done: boolean };

/**
 * What a new vault still needs before its leader can trade: the seed arriving on Hyperliquid and, in API-key mode,
 * activation (the first deposit does it too) and the API key registered there. Polls until everything is done.
 */
export function useVaultReadiness(vault: Address, details: VaultDetails | null) {
  const strict = details?.state.mode === TradingMode.Strict;
  const agent = details?.state.agent ?? zeroAddress;
  const core = useCoreAccount(vault);

  const localAgent = useReadContract({
    address: deployment?.localCore,
    abi: localCoreAbi,
    functionName: 'agentOf',
    args: [vault],
    chainId: chain.id,
    query: { enabled: isLocal && !strict && Boolean(deployment?.localCore), refetchInterval: 3_000 },
  });
  const liveAgents = useQuery({
    queryKey: ['extra-agents', vault],
    enabled: !isLocal && !strict && agent !== zeroAddress,
    refetchInterval: 5_000,
    queryFn: () => getInfoClient().extraAgents({ user: vault }),
  });

  if (!details) return { ready: false, steps: [] as ReadinessStep[], loading: true };
  const { state } = details;
  const keyDone = strict
    ? true
    : isLocal
      ? (localAgent.data ?? zeroAddress).toLowerCase() === agent.toLowerCase() && agent !== zeroAddress
      : Boolean(liveAgents.data?.some((a) => a.address.toLowerCase() === agent.toLowerCase()));
  // Strict mode needs no activation step: the leader's first order activates the vault in the same transaction.
  const steps: ReadinessStep[] = [
    { key: 'funded', done: (core.data?.accountValue ?? 0) > 0 },
    ...(strict
      ? []
      : [
          { key: 'activated' as const, done: state.activated },
          { key: 'key' as const, done: keyDone },
        ]),
  ];
  return { ready: steps.every((step) => step.done), steps, loading: false };
}
