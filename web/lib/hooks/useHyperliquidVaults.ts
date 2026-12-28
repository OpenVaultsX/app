'use client';

import { useQuery } from '@tanstack/react-query';

import { isTestnet } from '@/lib/config/network';
import { fromHyperliquid, type HyperliquidVaultStats } from '@/lib/vaults/listing';

const STATS_URL = `https://stats-data.hyperliquid.xyz/${isTestnet ? 'Testnet' : 'Mainnet'}/vaults`;

/**
 * Native Hyperliquid vaults, from the same public stats file app.hyperliquid.xyz loads for its vault list. The local
 * devnet shows mainnet's, like its market data.
 */
export function useHyperliquidVaults(enabled = true) {
  return useQuery({
    queryKey: ['hyperliquid-vaults', STATS_URL],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const response = await fetch(STATS_URL);
      if (!response.ok) throw new Error(`Hyperliquid vault list: HTTP ${response.status}`);
      return fromHyperliquid((await response.json()) as HyperliquidVaultStats[]);
    },
  });
}
