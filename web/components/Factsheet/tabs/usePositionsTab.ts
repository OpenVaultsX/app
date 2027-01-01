'use client';

import type { Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { usdcToNumber } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** The positions tab: the vault's HyperCore account, its exposure against the net assets and the cap. */
export function usePositionsTab(vault: Address, details: VaultDetails, stat: VaultStats | undefined) {
  const core = useCoreAccount(vault);
  const positions = core.data?.positions ?? [];
  return {
    loading: core.isLoading,
    positions,
    spot: core.data?.spot ?? [],
    orders: core.data?.openOrders ?? [],
    nav: usdcToNumber(details.netAssets ?? 0n),
    total: positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0),
    cap: stat ? exposureCap(stat) : null,
  };
}
