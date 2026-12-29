import { describe, expect, it } from 'vitest';

import { hip3Asset, spotAsset, type Market } from '@/lib/types/market';

import { canAddMarkets, marketMatches, terminalMarkets, type TerminalMarketsInput } from './markets';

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

// Dex indexes as perpDexs lists them live (1 xyz, 8 para); dex 3 is not allowed by the platform.
const all: Market[] = [
  perp(0, 'BTC'),
  perp(1, 'ETH'),
  hip3(1, 0, 'xyz:XYZ100', 'XYZ'),
  hip3(1, 1, 'xyz:TSLA', 'XYZ'),
  hip3(8, 0, 'para:GOLD', 'Paragon'),
  hip3(3, 0, 'flx:OIL', 'Felix'),
  spot(107, 'HYPE/USDC', 150),
  spot(140, 'UBTC/USDC', 197),
  spot(1, 'PURR/USDC', 1),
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
const xyz = { kind: 'dex', dex: 1, name: 'xyz', label: 'XYZ', markets: 2 } as const;

describe('terminalMarkets', () => {
  it('API vault: main perps active; every market of an allowed dex and allowed spot pairs inactive, with what adds them', () => {
    const { tradable, markets } = terminalMarkets(base);
    expect(coins(tradable)).toEqual(['BTC', 'ETH']);
    expect(markets.map((m) => [m.coin, m.active])).toEqual([
      ['BTC', true],
      ['ETH', true],
      ['xyz:XYZ100', false],
      ['xyz:TSLA', false],
      ['para:GOLD', false],
      // flx: not allowed by the platform; HYPE/USDC: allowed after the vault was created, so an API vault may not
      // track it (OpenVaultOps.trackSpot); PURR/USDC: no oracle. None can be traded, so none is listed.
      ['@140', false],
    ]);
    // Both xyz markets point at the same addition: the whole dex, two markets.
    expect(markets.find((m) => m.coin === 'xyz:TSLA')?.add).toEqual(xyz);
    expect(markets.find((m) => m.coin === 'xyz:XYZ100')?.add).toBe(markets.find((m) => m.coin === 'xyz:TSLA')?.add);
    expect(markets.find((m) => m.coin === 'para:GOLD')?.add).toEqual({
      kind: 'dex',
      dex: 8,
      name: 'para',
      label: 'Paragon',
      markets: 1,
    });
    expect(markets.find((m) => m.coin === '@140')?.add).toEqual({
      kind: 'spot',
      spotIndex: 140,
      token: 197,
      label: 'UBTC/USDC',
    });
    expect(markets.filter((m) => m.active).every((m) => m.add === undefined)).toBe(true);
  });

  it('API vault: a tracked dex and token turn active, nothing left to add for them', () => {
    const { tradable, markets } = terminalMarkets({ ...base, trackedDexes: [0, 1], trackedSpots: [140] });
    expect(coins(tradable)).toEqual(['BTC', 'ETH', 'xyz:XYZ100', 'xyz:TSLA', '@140']);
    expect(markets.filter((m) => !m.active).map((m) => m.coin)).toEqual(['para:GOLD']);
    const tsla = markets.find((m) => m.coin === 'xyz:TSLA');
    expect(tsla?.active).toBe(true);
    expect(tsla?.add).toBeUndefined();
  });

  it('public vault: exactly the markets listed at creation, all active, nothing to add', () => {
    const listed = [0, hip3Asset(8, 0), spotAsset(107)];
    const { tradable, markets } = terminalMarkets({ ...base, strict: true, listed });
    expect(coins(tradable)).toEqual(['BTC', 'para:GOLD', '@107']);
    expect(markets.map((m) => [m.coin, m.active, m.add])).toEqual([
      ['BTC', true, undefined],
      ['para:GOLD', true, undefined],
      ['@107', true, undefined],
    ]);
  });
});

describe('marketMatches', () => {
  const gold = hip3(8, 0, 'para:GOLD', 'Paragon');
  it('finds a dex market by its name, its coin key or its dex', () => {
    expect(marketMatches(gold, 'gold')).toBe(true);
    expect(marketMatches(gold, 'para:')).toBe(true);
    expect(marketMatches(gold, ' PARAGON ')).toBe(true);
    expect(marketMatches(gold, 'xyz')).toBe(false);
    expect(marketMatches(gold, 'TSLA')).toBe(false);
  });
  it('an empty query matches everything; a spot pair by either token', () => {
    expect(marketMatches(gold, '  ')).toBe(true);
    expect(marketMatches(spot(140, 'UBTC/USDC', 197), 'usdc')).toBe(true);
    expect(marketMatches(perp(0, 'BTC'), 'usdc')).toBe(false);
  });
});

describe('canAddMarkets', () => {
  it('only the leader of an API vault that is not stopped', () => {
    expect(canAddMarkets({ isLeader: true, strict: false, emergency: false })).toBe(true);
    expect(canAddMarkets({ isLeader: false, strict: false, emergency: false })).toBe(false);
    expect(canAddMarkets({ isLeader: true, strict: true, emergency: false })).toBe(false);
    expect(canAddMarkets({ isLeader: true, strict: false, emergency: true })).toBe(false);
  });
});
