'use client';

import type { Address } from 'viem';

import { explorerUrl } from '@/lib/config/network';
import { withdrawalFeeBps, type VaultContract } from '@/lib/vaults/contract';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { TradingMode } from '@/lib/types/vault';
import { exposureCap } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** The terms tab: the vault's own rules beside the platform's tunables of its factory. */
export function useTermsTab(vault: Address, details: VaultContract, stat: VaultStats | undefined) {
  const tunables = usePlatformTunables(details.factory ?? undefined);
  return {
    tunables,
    strict: details.state.mode === TradingMode.Strict,
    cap: stat ? exposureCap(stat) : null,
    explorer: explorerUrl('address', vault),
    /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
    withdrawalFee: withdrawalFeeBps(details),
  };
}
