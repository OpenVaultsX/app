'use client';

import { useEffect, useState } from 'react';

import { useFavorites } from '@/lib/hooks/useFavorites';
import type { MarketStats } from '@/lib/hooks/useMarketData';
import type { Market } from '@/lib/types/market';

/** The market strip's figures: the 24 h change of the mark price, and whether the market is starred. */
export function useMarketBar(market: Market | undefined, stats: MarketStats | null) {
  const change = stats && stats.prevDayPx > 0 ? stats.markPx - stats.prevDayPx : null;
  const changePct = change !== null && stats ? (change / stats.prevDayPx) * 100 : null;
  const { isFavorite, toggle } = useFavorites();
  const starred = market ? isFavorite(market.coin) : false;
  return {
    change,
    changePct,
    up: (change ?? 0) >= 0,
    starred,
    toggleStar: () => {
      if (market) toggle(market.coin);
    },
  };
}

/** Time left to the next hourly funding payment, hh:mm:ss, ticking each second. */
export function useFundingCountdown() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  return fundingCountdown(now);
}

export const fundingCountdown = (now: number) => {
  const left = Math.floor((3_600_000 - (now % 3_600_000)) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(left / 3600))}:${pad(Math.floor((left % 3600) / 60))}:${pad(left % 60)}`;
};
