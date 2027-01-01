'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { Market } from '@/lib/types/market';

/** The leverage the vault's account trades `market` at (what Hyperliquid applies to its next order there). */
export function useAssetLeverage(vault: Address, market: Market | null) {
  return useQuery({
    queryKey: ['asset-leverage', vault, market?.coin],
    enabled: Boolean(market) && market?.kind === 'perp',
    refetchInterval: 10_000,
    queryFn: async () => {
      if (!market) return null;
      const data = await getInfoClient().activeAssetData({ user: vault, coin: market.coin });
      return { value: data.leverage.value, cross: data.leverage.type === 'cross' };
    },
  });
}
