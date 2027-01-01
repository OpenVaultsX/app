'use client';

import { useMids } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import type { CoreAccountView } from '@/lib/types/core';

/** The account's spot tokens (USDC aside) and each one's mid price, NaN where the market is not known. */
export function useHoldingsTables(spot: CoreAccountView['spot']) {
  const mids = useMids();
  const markets = useMarkets().data;
  const spotCoin = (token: string) => markets?.find((m) => m.kind === 'spot' && m.label === `${token}/USDC`)?.coin;
  return {
    tokens: spot.filter((b) => b.coin !== 'USDC' && b.total > 0),
    midOf: (token: string) => {
      const coin = spotCoin(token);
      return coin ? Number(mids[coin]) : NaN;
    },
  };
}
