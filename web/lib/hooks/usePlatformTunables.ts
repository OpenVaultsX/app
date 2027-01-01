'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { VaultFactory } from '@/lib/contracts';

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
   *  reduce-only IOCs on it, nothing a payment is charged (VaultFactory.closeBps). */
  closeBps: number;
};

/** The platform tunables as a factory holds them now: `factory`, the one a vault was created on (each vault reads its
 *  own: `minWithdrawal`, `takerFeeBps` and `coreCreditBlocks` of an earlier platform's vault are that factory's), or
 *  the current one; the current one's when the vault's factory cannot be read. Undefined until read. */
export function usePlatformTunables(factory?: Address): PlatformTunables | undefined {
  const current = deployment?.factory;
  const query = { staleTime: 60_000, refetchInterval: 60_000 } as const;
  const own = useReadContract({
    address: factory ?? current,
    abi: VaultFactory.tunables,
    functionName: 'tunables',
    chainId: chain.id,
    query: { ...query, enabled: Boolean(factory ?? current) },
  });
  const fallback = useReadContract({
    address: current,
    abi: VaultFactory.tunables,
    functionName: 'tunables',
    chainId: chain.id,
    query: { ...query, enabled: Boolean(current && factory && own.isError) },
  });
  const t = own.data ?? (own.isError ? fallback.data : undefined);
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
