'use client';

import type { Address } from 'viem';

import { useMarkets } from '@/lib/hooks/useMarkets';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useVault } from '@/lib/hooks/useVault';

/** One live vault's fixed terms, read from its contract: its details, the platform's tunables of its factory and the
 *  names of its markets (`#asset` for one the market list does not know). */
export function useVaultTerms(address: Address) {
  const { details } = useVault(address);
  const tunables = usePlatformTunables(details?.factory ?? undefined);
  const markets = useMarkets();
  return {
    details,
    tunables,
    names:
      details?.markets.map((asset) => markets.data?.find((market) => market.asset === asset)?.coin ?? `#${asset}`) ??
      [],
  };
}
