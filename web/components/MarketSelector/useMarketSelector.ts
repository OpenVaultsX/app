'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { useFavorites } from '@/lib/hooks/useFavorites';
import { useAllMarketStats, type MarketRowStats } from '@/lib/hooks/useMarketData';
import { marketMatches, type TerminalMarket } from '@/lib/terminal/markets';
import type { Market } from '@/lib/types/market';

export type Tab = 'all' | 'perp' | 'spot' | 'hip3' | 'favorites';
export type SortKey = 'symbol' | 'price' | 'change' | 'funding' | 'volume' | 'oi';
export type Sort = { key: SortKey; ascending: boolean };

/** Which tab a market belongs to: main-dex perps, spot pairs or HIP-3 perps. */
const tabOf = (market: Market): Exclude<Tab, 'all' | 'favorites'> =>
  market.kind === 'spot' ? 'spot' : market.dex ? 'hip3' : 'perp';

type RowInput = {
  tab: Tab;
  query: string;
  favorites: ReadonlySet<string>;
  stats: ReadonlyMap<string, MarketRowStats>;
  sort: Sort;
  mids: Record<string, string>;
};

/** The picker's rows: the tab's markets that match the search, active first, each part by the chosen column. */
export function marketRows(markets: TerminalMarket[], { tab, query, favorites, stats, sort, mids }: RowInput) {
  const change = (s?: MarketRowStats) => (s && s.prevDayPx > 0 ? s.markPx / s.prevDayPx - 1 : null);
  const value = (market: Market): number | string | null => {
    const s = stats.get(market.coin);
    switch (sort.key) {
      case 'symbol':
        return market.label;
      case 'price':
        return s?.markPx ?? Number(mids[market.coin] ?? 0);
      case 'change':
        return change(s);
      case 'funding':
        return s?.funding ?? null;
      case 'volume':
        return s?.dayVolume ?? null;
      case 'oi':
        return s?.openInterest ?? null;
    }
  };
  return markets
    .filter((market) => {
      if (tab === 'favorites') {
        if (!favorites.has(market.coin)) return false;
      } else if (tab !== 'all' && tabOf(market) !== tab) return false;
      return marketMatches(market, query);
    })
    .map((market) => ({ market, stats: stats.get(market.coin), change: change(stats.get(market.coin)) }))
    .sort((a, b) => {
      // What the vault trades now first, then what it could add; each part by the chosen column.
      if (a.market.active !== b.market.active) return a.market.active ? -1 : 1;
      const x = value(a.market);
      const y = value(b.market);
      if (x === null) return 1;
      if (y === null) return -1;
      const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return sort.ascending ? order : -order;
    })
    .slice(0, 200);
}

/**
 * The market picker's state: open or shut (closed by Esc or a click outside), the search, tab and sort, the
 * favourites, the 24 h figures (read while open) and the rows they make.
 */
export function useMarketSelector(
  markets: TerminalMarket[],
  mids: Record<string, string>,
  onSelect: (market: Market) => void,
) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [sort, setSort] = useState<Sort>({ key: 'volume', ascending: false });
  const { favorites: favoriteList, toggle: toggleFavorite } = useFavorites();
  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);
  // The spot and HIP-3 tabs show only when this vault has (or could add) such markets.
  const hasSpot = markets.some((market) => market.kind === 'spot');
  const hasHip3 = markets.some((market) => market.dex);
  // Inactive rows bring the last column (add button or note) with them.
  const hasInactive = markets.some((market) => !market.active);
  const stats = useAllMarketStats(open, hasHip3);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const rows = useMemo(
    () => marketRows(markets, { tab, query, favorites, stats, sort, mids }),
    [markets, query, tab, favorites, stats, sort, mids],
  );

  return {
    root,
    open,
    query,
    tab,
    sort,
    favorites,
    hasSpot,
    hasHip3,
    hasInactive,
    rows,
    toggle: () => setOpen((value) => !value),
    setQuery,
    setTab,
    toggleFavorite,
    sortBy: (key: SortKey) =>
      setSort((current) => ({ key, ascending: current.key === key ? !current.ascending : key === 'symbol' })),
    pick: (market: TerminalMarket) => {
      if (!market.active) return;
      onSelect(market);
      setOpen(false);
      setQuery('');
    },
  };
}
