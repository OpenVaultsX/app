import { describe, expect, it } from 'vitest';

import type { Market } from '@/lib/types/market';

import { coinIconNames, coinIconUrl, isBlackIcon } from './coinIcon';

const market = (asset: number, coin: string, more: Partial<Market> = {}): Market => ({
  kind: 'perp',
  asset,
  coin,
  label: coin,
  szDecimals: 2,
  ...more,
});

const names = coinIconNames(
  [
    market(0, 'BTC'),
    market(1, 'kPEPE'),
    market(10_142, '@142', { kind: 'spot', label: 'UBTC/USDC' }),
    market(10_107, '@107', { kind: 'spot', label: 'HYPE/USDC' }),
    market(110_001, 'xyz:TSLA', { dex: 'XYZ' }),
    market(110_002, 'xyz:BTC', { dex: 'XYZ' }),
    market(200_004, 'io:TSLA', { dex: 'EntropyIO' }),
  ],
  new Map([
    [10_142, 0],
    [10_107, 159],
  ]),
);

describe("a market's picture", () => {
  it('is kept under the coin, a thousand of it included', () => {
    expect(names.get(0)).toEqual(['BTC']);
    expect(names.get(1)).toEqual(['PEPE']);
  });

  it('may come from another HIP-3 dex with the same ticker, never from a coin of the main dex', () => {
    expect(names.get(110_001)).toEqual(['xyz:TSLA', 'io:TSLA']);
    expect(names.get(200_004)).toEqual(['io:TSLA', 'xyz:TSLA']);
    expect(names.get(110_002)).toEqual(['xyz:BTC']);
  });

  it('is that of the perp that prices it for a spot pair', () => {
    expect(names.get(10_142)).toEqual(['BTC']);
    expect(names.get(10_107)).toEqual([]);
  });

  it('has an address with the colon escaped, and a light disc when it is black', () => {
    expect(coinIconUrl('xyz:TSLA')).toBe('https://app.hyperliquid.xyz/coins/xyz%3ATSLA.svg');
    expect([isBlackIcon('ETH'), isBlackIcon('BTC')]).toEqual([true, false]);
  });
});
