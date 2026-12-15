'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';

import { deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { Market } from '@/lib/types/market';

/** The leverage the vault's account trades `market` at (what Hyperliquid applies to its next order there). */
export function useAssetLeverage(vault: Address, market: Market | null) {
  const config = useConfig();
  return useQuery({
    queryKey: ['asset-leverage', vault, market?.coin],
    enabled: Boolean(market) && market?.kind === 'perp',
    refetchInterval: isLocal ? 2_000 : 10_000,
    queryFn: async () => {
      if (!market) return null;
      if (isLocal) {
        const core = deployment?.localCore;
        if (!core) return null;
        const value = await readContract(config, {
          address: core,
          abi: localCoreAbi,
          functionName: 'leverageOf',
          args: [vault, market.asset],
        });
        return { value: Number(value), cross: true };
      }
      const data = await getInfoClient().activeAssetData({ user: vault, coin: market.coin });
      return { value: data.leverage.value, cross: data.leverage.type === 'cross' };
    },
  });
}
