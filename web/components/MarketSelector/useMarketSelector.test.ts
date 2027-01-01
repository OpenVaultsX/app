import { describe, expect, it } from 'vitest';

import type { MarketRowStats } from '@/lib/hooks/useMarketData';
import type { TerminalMarket } from '@/lib/terminal/markets';

import { marketRows } from './useMarketSelector';

const market = (coin: string, over: Partial<TerminalMarket> = {}) =>
  ({
    coin,
    label: `${coin}-PERP`,
    kind: 'perp',
    asset: coin.length,
    szDecimals: 2,
    active: true,
    ...over,
  }) as TerminalMarket;
const row = (dayVolume: number, markPx = 1, prevDayPx = 1): MarketRowStats => ({
  ...{ markPx, prevDayPx, dayVolume, openInterest: null, funding: null },
});
const markets = [
  market('BTC'),
  market('ETH'),
  market('PURR/USDC', { kind: 'spot', label: 'PURR/USDC' }),
  market('xyz:GOLD', { dex: 'xyz', label: 'GOLD', active: false }),
];
const stats = new Map([
  ['BTC', row(900, 110, 100)],
  ['ETH', row(500)],
  ['PURR/USDC', row(50)],
  ['xyz:GOLD', row(9_000)],
]);
const base = {
  tab: 'all' as const,
  query: '',
  favorites: new Set<string>(),
  stats,
  sort: { key: 'volume' as const, ascending: false },
  mids: {},
};
const coins = (rows: ReturnType<typeof marketRows>) => rows.map((r) => r.market.coin);

describe('marketRows', () => {
  it('lists what the vault trades before what it could add, each part by the chosen column', () => {
    expect(coins(marketRows(markets, base))).toEqual(['BTC', 'ETH', 'PURR/USDC', 'xyz:GOLD']);
    expect(coins(marketRows(markets, { ...base, sort: { key: 'volume', ascending: true } }))).toEqual([
      'PURR/USDC',
      'ETH',
      'BTC',
      'xyz:GOLD',
    ]);
    expect(marketRows(markets, base)[0].change).toBeCloseTo(0.1);
  });

  it('keeps to the tab, the favourites and the search', () => {
    expect(coins(marketRows(markets, { ...base, tab: 'spot' }))).toEqual(['PURR/USDC']);
    expect(coins(marketRows(markets, { ...base, tab: 'hip3' }))).toEqual(['xyz:GOLD']);
    expect(coins(marketRows(markets, { ...base, tab: 'favorites', favorites: new Set(['ETH']) }))).toEqual(['ETH']);
    expect(coins(marketRows(markets, { ...base, query: 'et' }))).toEqual(['ETH']);
  });
});
