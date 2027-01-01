'use client';

import { useFavorites } from '@/lib/hooks/useFavorites';
import { useAllMarketStats } from '@/lib/hooks/useMarketData';
import type { Market } from '@/lib/types/market';

/** The starred markets the vault may trade, in the order starred, with their 24 h change in %. */
export function useFavoritesBar(markets: Market[]) {
  const { favorites } = useFavorites();
  const stats = useAllMarketStats(true);
  const items = favorites.flatMap((coin) => {
    const market = markets.find((m) => m.coin === coin);
    if (!market) return [];
    const row = stats.get(market.coin);
    const change = row && row.prevDayPx > 0 ? (row.markPx / row.prevDayPx - 1) * 100 : null;
    return [{ market, change }];
  });
  return { items };
}
