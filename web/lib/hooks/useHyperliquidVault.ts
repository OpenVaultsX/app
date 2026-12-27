'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { hyperliquidVaultFigures, type HyperliquidVaultFigures } from '@/lib/vaults/hyperliquidDetails';

export type HyperliquidVault = Awaited<ReturnType<ReturnType<typeof getInfoClient>['vaultDetails']>> &
  HyperliquidVaultFigures;

/** A native Hyperliquid vault from the info API, with its key figures on Discover's definitions and a PnL index. */
export function useHyperliquidVault(vault: Address) {
  return useQuery({
    queryKey: ['hyperliquid-vault', vault],
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<HyperliquidVault> => {
      const details = await getInfoClient().vaultDetails({ vaultAddress: vault });
      return { ...details, ...hyperliquidVaultFigures(details) };
    },
  });
}
