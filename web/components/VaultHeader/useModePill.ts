'use client';

import { useMarkets } from '@/lib/hooks/useMarkets';
import type { VaultContract } from '@/lib/vaults/contract';
import { isHip3Asset } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';

/** The vault's mode and, in strict mode, the names of the markets its leader may trade. */
export function useModePill(details: VaultContract) {
  const markets = useMarkets();
  return {
    strict: details.state.mode === TradingMode.Strict,
    names: details.markets.map((asset) => markets.data?.find((m) => m.asset === asset)?.coin ?? `#${asset}`),
    hip3: details.markets.some(isHip3Asset),
  };
}
