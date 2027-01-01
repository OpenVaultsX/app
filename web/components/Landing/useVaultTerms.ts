'use client';

import type { Address } from 'viem';

import { useMarkets } from '@/lib/hooks/useMarkets';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { withdrawalFeeBps } from '@/lib/vaults/contract';

/** One live vault's fixed terms, read from its contract: its details, the platform's tunables of its factory and the
 *  names of its markets (`#asset` for one the market list does not know). */
export function useVaultTerms(address: Address) {
  const { details } = useVaultContract(address);
  const tunables = usePlatformTunables(details?.factory ?? undefined);
  const markets = useMarkets();
  return {
    details,
    tunables,
    /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
    withdrawalFee: details ? withdrawalFeeBps(details) : null,
    names:
      details?.markets.map((asset) => markets.data?.find((market) => market.asset === asset)?.coin ?? `#${asset}`) ??
      [],
  };
}
