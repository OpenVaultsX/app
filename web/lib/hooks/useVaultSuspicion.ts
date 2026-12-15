'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { OutsideItem } from '@/lib/vaults/outside';
import { vaultSuspicion, type LedgerEntry, type SuspicionLevel, type SuspicionReason } from '@/lib/vaults/suspicion';

export type VaultSuspicion = { level: SuspicionLevel; reasons: SuspicionReason[]; loading: boolean };

/**
 * What the vault's API key did with the account besides trading, from its Hyperliquid ledger history (and, on the
 * vault page, the money outside the share price now). Only for vaults with a key: a strict vault has none. The local
 * devnet has no Hyperliquid history, so nothing is flagged there.
 */
export function useVaultSuspicion(
  vault: Address,
  options: { hasKey: boolean; trackedVaults?: readonly Address[]; outside?: readonly OutsideItem[] },
): VaultSuspicion {
  const ledger = useQuery({
    queryKey: ['vault-ledger', vault],
    enabled: options.hasKey && !isLocal,
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async (): Promise<LedgerEntry[]> =>
      (await getInfoClient().userNonFundingLedgerUpdates({ user: vault, startTime: 0 })) as unknown as LedgerEntry[],
  });
  if (!options.hasKey) return { level: 'none', reasons: [], loading: false };
  const result = vaultSuspicion({
    vault,
    trackedVaults: options.trackedVaults ?? [],
    ledger: ledger.data ?? [],
    outside: options.outside ?? [],
  });
  return { ...result, loading: ledger.isLoading };
}
