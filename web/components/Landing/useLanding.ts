'use client';

import { useMemo } from 'react';

import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { usePlatformFees } from '@/lib/hooks/usePlatformFees';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useTheme } from '@/lib/theme';
import type { VaultStats } from '@/lib/vaults/stats';

/** The platform's figures over our listed vaults: money in them, how many, what they made over 30 days; null while
 *  they are not known. */
export function platformFigures(listed: readonly VaultStats[], known: boolean) {
  const earnings = listed.map((vault) => vault.pnlMonth ?? null).filter((value): value is number => value !== null);
  return {
    tvl: known ? listed.reduce((sum, vault) => sum + vault.tvl, 0) : null,
    count: known ? listed.length : null,
    earned: known && earnings.length ? earnings.reduce((sum, value) => sum + value, 0) : null,
  };
}

/** The landing page's live data: our listed vaults by value, the vault whose terms it shows, the platform's figures
 *  and fees, and whether creation is paused. */
export function useLanding() {
  const { icon } = useTheme();
  // Our vaults' figures through lib/data (the indexer's one `vaults` answer, else the direct reads), like every list.
  const { stats: allStats, isLoading, isDeployed } = useVaultStats();
  const fees = usePlatformFees();
  const { creationPaused } = useFactoryStatus();

  const ourListed = useMemo(
    () => allStats.filter((vault) => vault.mode !== 'hyperliquid' && !vault.testCase && !vault.draft),
    [allStats],
  );
  const byTvl = useMemo(() => [...ourListed].sort((a, b) => b.tvl - a.tvl), [ourListed]);
  // The terms panel shows the largest public vault, whose rules the contract enforces; with none yet, the largest live
  // vault of any kind, so the panel is never empty while a vault runs.
  const live = byTvl.filter((vault) => !vault.stopped);
  const loading = isLoading;
  return {
    icon,
    byTvl,
    total: ourListed.length,
    largestPublic: live.find((vault) => vault.mode === 'public') ?? live[0],
    loading,
    isDeployed,
    stats: platformFigures(ourListed, !loading && isDeployed),
    fees,
    creationPaused,
  };
}
