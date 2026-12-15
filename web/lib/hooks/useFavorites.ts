'use client';

import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'hypervaults:favorite-markets';
/** Until the trader stars their own, the markets most people watch, as on Hyperliquid. */
const DEFAULTS = ['BTC', 'ETH', 'SOL', 'HYPE'];
const listeners = new Set<() => void>();
let cache: { raw: string | null; list: string[] } | null = null;

const read = (): string[] => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Storage blocked: defaults for this visit.
  }
  if (cache && cache.raw === raw) return cache.list;
  let list = DEFAULTS;
  if (raw !== null) {
    try {
      list = JSON.parse(raw) as string[];
    } catch {
      list = DEFAULTS;
    }
  }
  cache = { raw, list };
  return list;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => event.key === KEY && listener();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
};

/** Starred markets (coin keys), shared by the favourites bar, the market strip and the market picker. */
export function useFavorites() {
  const list = useSyncExternalStore(subscribe, read, () => DEFAULTS);
  const toggle = useCallback((coin: string) => {
    const current = read();
    const next = current.includes(coin) ? current.filter((c) => c !== coin) : [...current, coin];
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      cache = { raw: JSON.stringify(next), list: next };
    }
    listeners.forEach((listener) => listener());
  }, []);
  return { favorites: list, isFavorite: (coin: string) => list.includes(coin), toggle };
}
