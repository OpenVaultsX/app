'use client';

import { useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';

/** VaultFactory.PlatformTunables: values every vault reads live, which the platform (a Safe) may change within the
 *  bounds written in VaultFactory (docs/PARAMETERS.md section 2a). */
export type PlatformTunables = {
  /** USDC, 6 decimals. */
  minWithdrawal: bigint;
  takerFeeBps: number;
  closeSlippageCapBps: number;
  /** Seconds. */
  closeRetryDelay: number;
  maxTraderTtl: number;
  coreCreditBlocks: number;
};

/** The platform tunables as the factory holds them now; undefined until read. */
export function usePlatformTunables(): PlatformTunables | undefined {
  const read = useReadContract({
    address: deployment?.factory,
    abi: vaultFactoryAbi,
    functionName: 'tunables',
    chainId: chain.id,
    query: { enabled: Boolean(deployment?.factory), staleTime: 60_000, refetchInterval: 60_000 },
  });
  const t = read.data;
  if (!t) return undefined;
  return {
    minWithdrawal: BigInt(t.minWithdrawal),
    takerFeeBps: Number(t.takerFeeBps),
    closeSlippageCapBps: Number(t.closeSlippageCapBps),
    closeRetryDelay: Number(t.closeRetryDelay),
    maxTraderTtl: Number(t.maxTraderTtl),
    coreCreditBlocks: Number(t.coreCreditBlocks),
  };
}
