'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { HistoryPoint } from '@/lib/performance/metrics';
import { historyFromPortfolio, type PortfolioPeriod } from '@/lib/performance/portfolio';

export type HyperliquidVault = Awaited<ReturnType<ReturnType<typeof getInfoClient>['vaultDetails']>> & {
  history: HistoryPoint[];
};

/** A native Hyperliquid vault from the info API, with its PnL history turned into a share-price-like index. */
export function useHyperliquidVault(vault: Address) {
  return useQuery({
    queryKey: ['hyperliquid-vault', vault],
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<HyperliquidVault> => {
      const details = await getInfoClient().vaultDetails({ vaultAddress: vault });
      const periods = Object.fromEntries(details.portfolio) as Record<string, PortfolioPeriod>;
      const history = historyFromPortfolio({ allTime: periods.allTime, month: periods.month, week: periods.week });
      return { ...details, history };
    },
  });
}
