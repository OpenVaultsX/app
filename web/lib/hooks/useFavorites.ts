'use client';

import { useCallback } from 'react';

import { createStored } from '@/lib/hooks/useStored';

/** Until the trader stars their own, the markets most people watch, as on Hyperliquid. */
const DEFAULTS = ['BTC', 'ETH', 'SOL', 'HYPE'];

const isCoinList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const useStoredFavorites = createStored<string[]>('hypervaults:favorite-markets', DEFAULTS, isCoinList);

/** Starred markets (coin keys), shared by the favourites bar, the market strip and the market picker. */
export function useFavorites() {
  const [list, setList] = useStoredFavorites();
  const toggle = useCallback(
    (coin: string) => setList(list.includes(coin) ? list.filter((c) => c !== coin) : [...list, coin]),
    [list, setList],
  );
  return { favorites: list, isFavorite: (coin: string) => list.includes(coin), toggle };
}
