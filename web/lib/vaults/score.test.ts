import { describe, expect, it } from 'vitest';

import type { ListedVault } from './listing';
import { customScores, DEFAULT_WEIGHTS, parseWeights, percentileRanks, withScores } from './score';

const vault = (over: Partial<ListedVault>): ListedVault => ({
  source: 'hyperliquid',
  address: '0x0000000000000000000000000000000000000001',
  name: 'Vault',
  leader: '0x0000000000000000000000000000000000000002',
  tags: [],
  tvl: 100_000,
  month: null,
  apr: null,
  week: null,
  pnlMonth: null,
  pnlAll: null,
  drawdown: null,
  consistency: null,
  createdAt: null,
  spark: [],
  ...over,
});

describe('percentile ranks', () => {
  it('spreads values from 0 (worst) to 1 (best), sharing the middle rank on ties', () => {
    expect(percentileRanks([10, 30, 20], true)).toEqual([0, 1, 0.5]);
    expect(percentileRanks([10, 30, 20], false)).toEqual([1, 0, 0.5]);
    expect(percentileRanks([5, 5, 1], true)).toEqual([0.75, 0.75, 0]);
  });

  it('ranks a missing value at 0.5 and a lone value at 1', () => {
    expect(percentileRanks([null, 3, 1], true)).toEqual([0.5, 1, 0]);
    expect(percentileRanks([7, undefined], true)).toEqual([1, 0.5]);
  });
});

describe('custom score', () => {
  const a = vault({ month: 0.1, drawdown: 0.2, consistency: 0.5, tvl: 1_000 });
  const b = vault({ month: 0.05, drawdown: 0.02, consistency: 0.7, tvl: 50_000 });
  const c = vault({ month: -0.02, drawdown: 0.1, consistency: 0.3, tvl: 10_000 });

  it('is the weighted mean of the ranks, on 0..100', () => {
    expect(customScores([a, b, c], { month: 100, drawdown: 0, consistency: 0, tvl: 0 })).toEqual([100, 50, 0]);
    expect(customScores([a, b, c], { month: 0, drawdown: 100, consistency: 0, tvl: 0 })).toEqual([0, 100, 50]);
    // month: a 1, b .5, c 0; drawdown: a 0, b 1, c .5 → equal weights average them.
    expect(customScores([a, b, c], { month: 50, drawdown: 50, consistency: 0, tvl: 0 })).toEqual([50, 75, 25]);
  });

  it('treats a missing figure as middling', () => {
    const blank = vault({ month: null });
    expect(customScores([a, blank, c], { month: 100, drawdown: 0, consistency: 0, tvl: 0 })).toEqual([100, 50, 0]);
  });

  it('scores everyone 0 when every weight is 0, and ignores junk weights', () => {
    expect(customScores([a, b], { month: 0, drawdown: 0, consistency: 0, tvl: 0 })).toEqual([0, 0]);
    expect(customScores([a, b], { month: Number.NaN, drawdown: -5, consistency: 0, tvl: 100 })).toEqual([0, 100]);
  });

  it('attaches the score to each vault', () => {
    expect(withScores([a, b, c], DEFAULT_WEIGHTS).map((v) => typeof v.score)).toEqual(['number', 'number', 'number']);
  });
});

describe('stored weights', () => {
  it('falls back to the defaults for missing or malformed values', () => {
    expect(parseWeights(null)).toEqual(DEFAULT_WEIGHTS);
    expect(parseWeights('not json')).toEqual(DEFAULT_WEIGHTS);
    expect(parseWeights('{"month":10,"tvl":"x","drawdown":250}')).toEqual({
      ...DEFAULT_WEIGHTS,
      month: 10,
      drawdown: 100,
    });
  });
});
