import { describe, expect, it } from 'vitest';

import { hip3Asset, spotAsset, type Market } from '@/lib/types/market';

import { terminalMarkets, type TerminalMarketsInput } from './markets';

const perp = (asset: number, coin: string): Market => ({
  kind: 'perp',
  asset,
  coin,
  label: `${coin}-PERP`,
  szDecimals: 4,
});
const hip3 = (dex: number, index: number, coin: string, name: string): Market => ({
  kind: 'perp',
  asset: hip3Asset(dex, index),
  coin,
  label: coin,
  szDecimals: 2,
  dex: name,
});
const spot = (index: number, label: string, token: number): Market => ({
  kind: 'spot',
  asset: spotAsset(index),
  coin: `@${index}`,
  label,
  szDecimals: 2,
  token,
});

// Dex indexes as perpDexs lists them live (1 xyz, 8 para).
const all: Market[] = [
  perp(0, 'BTC'),
  perp(1, 'ETH'),
  hip3(1, 0, 'xyz:XYZ100', 'XYZ'),
  hip3(1, 1, 'xyz:TSLA', 'XYZ'),
  hip3(8, 0, 'para:GOLD', 'Paragon'),
  spot(107, 'HYPE/USDC', 150),
  spot(140, 'UBTC/USDC', 197),
];
const base: TerminalMarketsInput = {
  all,
  strict: false,
  listed: [],
  trackedDexes: [0],
  trackedSpots: [],
  allowedDexes: [1, 8],
  allowedSpots: [
    { spotIndex: 140, setAt: 100n },
    { spotIndex: 107, setAt: 900n },
  ],
  createdBlock: 500n,
};
const coins = (markets: readonly Market[]) => markets.map((m) => m.coin);

describe('terminalMarkets', () => {
  it('API vault: main perps only until a dex or token is tracked; the rest is offered under More markets', () => {
    const { tradable, more } = terminalMarkets(base);
    expect(coins(tradable)).toEqual(['BTC', 'ETH']);
    expect(more.dexes).toEqual([
      { index: 1, name: 'xyz', label: 'XYZ', markets: 2 },
      { index: 8, name: 'para', label: 'Paragon', markets: 1 },
    ]);
    // HYPE/USDC was allowed after the vault was created: an API vault may not track it (OpenVaultOps.trackSpot).
    expect(more.spots).toEqual([{ spotIndex: 140, token: 197, label: 'UBTC/USDC' }]);
  });

  it('API vault: a tracked dex and token join the list and leave More markets', () => {
    const { tradable, more } = terminalMarkets({ ...base, trackedDexes: [0, 1], trackedSpots: [140] });
    expect(coins(tradable)).toEqual(['BTC', 'ETH', 'xyz:XYZ100', 'xyz:TSLA', '@140']);
    expect(more.dexes.map((d) => d.name)).toEqual(['para']);
    expect(more.spots).toEqual([]);
  });

  it('public vault: exactly the markets listed at creation, nothing more to add', () => {
    const listed = [0, hip3Asset(8, 0), spotAsset(107)];
    const { tradable, more } = terminalMarkets({ ...base, strict: true, listed });
    expect(coins(tradable)).toEqual(['BTC', 'para:GOLD', '@107']);
    expect(more).toEqual({ dexes: [], spots: [] });
  });
});
