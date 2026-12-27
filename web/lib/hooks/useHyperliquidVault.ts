'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { hyperliquidDetailFigures, type HyperliquidDetailFigures } from '@/lib/vaults/adapters/hyperliquid';

export type HyperliquidVault = Awaited<ReturnType<ReturnType<typeof getInfoClient>['vaultDetails']>> & {
  figures: HyperliquidDetailFigures;
};

/** A native Hyperliquid vault from the info API: the raw answer (positions tab, followers, description) and its
 *  figures on VaultStats' definitions (adapters/hyperliquid). */
export function useHyperliquidVault(vault: Address) {
  return useQuery({
    queryKey: ['hyperliquid-vault', vault],
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<HyperliquidVault> => {
      const details = await getInfoClient().vaultDetails({ vaultAddress: vault });
      return { ...details, figures: hyperliquidDetailFigures(details) };
    },
  });
}
