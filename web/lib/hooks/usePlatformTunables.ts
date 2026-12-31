'use client';

import { useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';

/** VaultFactory.PlatformTunables: values every vault reads live, which the platform (a Safe) may change within the
 *  bounds written in VaultFactory (docs/PARAMETERS.md section 2a). */
export type PlatformTunables = {
  /** Smallest deposit or withdrawal (USDC, 6 decimals), unless the withdrawal takes all of the holder's shares. */
  minWithdrawal: bigint;
  takerFeeBps: number;
  /** Seconds. */
  maxTraderTtl: number;
  coreCreditBlocks: number;
  /** Public vaults: the platform's fee on a market order's notional (at most the order cap), bps, paid by the leader
   *  with their own shares and sent to the platform's HyperCore account with the order. */
  platformTradeFeeBps: number;
  /** The closing band of a market the platform has not set one for (bps): the price band of the closing rounds'
   *  orders on it and the slippage part of a withdrawal's charge on its share of it (VaultFactory.closeBps). */
  closeBps: number;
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
    maxTraderTtl: Number(t.maxTraderTtl),
    coreCreditBlocks: Number(t.coreCreditBlocks),
    platformTradeFeeBps: Number(t.platformTradeFeeBps),
    closeBps: Number(t.closeBps),
  };
}
