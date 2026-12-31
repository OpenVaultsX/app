import { describe, expect, it } from 'vitest';

import type { CoreAccountView } from '@/lib/types/core';

import { closableNotional, closeMarketsFor, withdrawalStage } from './quotes';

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
    expect(withdrawalStage({ cash: 0n, needThrough: 100n })).toBe('coming');
    expect(withdrawalStage({ cash: 99n, needThrough: 100n })).toBe('coming');
    expect(withdrawalStage({ cash: 100n, needThrough: 100n })).toBe('ready');
  });
});

describe('closableNotional', () => {
  const account = {
    exposure: 12_345.678901,
    positions: [],
    spot: [
      { coin: 'USDC', token: 0, total: 500, entryNtl: 500 },
      { coin: 'HYPE', token: 150, total: 10, entryNtl: 200 },
      { coin: 'PURR', token: 1, total: 1000, entryNtl: 50 },
    ],
  } as unknown as CoreAccountView;

  it('is the perp notional of every dex read (ntlPos), what the contract charges the fees on', () => {
    expect(closableNotional(account)).toBe(12_345_678_901n);
  });

  it('adds the tracked tokens at their oracle and leaves untracked ones out, as OpenVaultBase._closeBase', () => {
    expect(closableNotional(account, [{ token: 150, oraclePx: 25.5 }])).toBe(12_345_678_901n + 255_000_000n);
  });

  it('counts a tracked token at its cost basis until its oracle is read, and a missing balance as nothing', () => {
    expect(closableNotional(account, [{ token: 150, oraclePx: null }])).toBe(12_345_678_901n + 200_000_000n);
    expect(closableNotional(account, [{ token: 999, oraclePx: 3 }])).toBe(12_345_678_901n);
    expect(closableNotional(undefined, [{ token: 150, oraclePx: 25 }])).toBe(0n);
  });
});
