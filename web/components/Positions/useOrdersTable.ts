'use client';

import { useMarkets } from '@/lib/hooks/useMarkets';

/** The orders table's market list: an order's market by its coin (spot orders read the pair's name). */
export function useOrdersTable() {
  const markets = useMarkets().data;
  return { marketOf: (coin: string) => markets?.find((m) => m.coin === coin) };
}
