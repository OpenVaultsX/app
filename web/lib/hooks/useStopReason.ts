'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, factories } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { stopReasonCode } from '@/lib/vaults/stopReason';

/** The reason code of a vault's stop from its `EmergencyTriggered` events (a vault stops once: the first one). */
export function firstStopReason(events: readonly { args: { reason?: unknown } }[]): number | null {
  return events.length ? stopReasonCode(events[0].args.reason) : null;
}

/**
 * Why a stopped vault stopped, read from its one `EmergencyTriggered` event on HyperEVM (the contract stores no
 * reason). For a stopped vault only (EmergencyPanel). Null until the chain answers, and when it cannot: the page then says only "Stopped".
 */
export function useStopReason(vault: Address): number | null {
  const client = usePublicClient({ chainId: chain.id });
  const from = factories.length ? Math.min(...factories.map((f) => f.startBlock)) : 0;
  const query = useQuery({
    queryKey: ['stop-reason', vault] as const,
    enabled: Boolean(client && factories.length),
    // A stop is final, and so is its reason.
    staleTime: Infinity,
    retry: 3,
    queryFn: async () =>
      firstStopReason(
        await client!.getContractEvents({
          address: vault,
          abi: openVaultAbi,
          eventName: 'EmergencyTriggered',
          fromBlock: BigInt(from),
        }),
      ),
  });
  return query.data ?? null;
}
