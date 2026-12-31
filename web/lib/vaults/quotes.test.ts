import { describe, expect, it } from 'vitest';

import type { CoreAccountView } from '@/lib/types/core';

import { closeMarketsFor, withdrawalStage } from './quotes';

const position = (coin: string, positionValue: number) =>
  ({ coin, positionValue }) as unknown as CoreAccountView['positions'][number];
const core = (positions: CoreAccountView['positions']) => ({ positions, spot: [] }) as unknown as CoreAccountView;
const markets = [
  { kind: 'perp' as const, coin: 'BTC', asset: 0 },
  { kind: 'perp' as const, coin: 'ETH', asset: 1 },
  { kind: 'perp' as const, coin: 'SOL', asset: 5 },
  { kind: 'spot' as const, coin: 'PURR', asset: 10_000 },
];

describe('closeMarketsFor', () => {
  it('lists the perp markets with positions in increasing asset order', () => {
    const r = closeMarketsFor(core([position('SOL', 100), position('BTC', 50)]), markets, 10);
    expect(r).toEqual({ markets: [0, 5], left: 0 });
  });

  it('keeps the largest positions when there are more than the cap, and counts the rest', () => {
    const r = closeMarketsFor(core([position('SOL', 100), position('BTC', 5), position('ETH', -500)]), markets, 2);
    expect(r).toEqual({ markets: [1, 5], left: 1 });
  });

  it('is empty without an account or a known market', () => {
    expect(closeMarketsFor(undefined, markets, 10)).toEqual({ markets: [], left: 0 });
    expect(closeMarketsFor(core([position('DOGE', 100)]), markets, 10)).toEqual({ markets: [], left: 0 });
  });
});

describe('withdrawalStage', () => {
  it('is ready once HyperEVM holds the USDC for it and every withdrawal before it, coming until then', () => {
    expect(withdrawalStage({ cash: 0n, owedThrough: 100n })).toBe('coming');
    expect(withdrawalStage({ cash: 99n, owedThrough: 100n })).toBe('coming');
    expect(withdrawalStage({ cash: 100n, owedThrough: 100n })).toBe('ready');
  });
});
