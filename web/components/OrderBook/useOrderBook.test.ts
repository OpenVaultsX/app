import { describe, expect, it } from 'vitest';

import { aggregationSteps, cumulative } from './useOrderBook';

describe('aggregationSteps', () => {
  it('starts at the market’s tick and groups to 5, 4, 3 and 2 significant figures above it', () => {
    const steps = aggregationSteps(65_432, 1);
    expect(steps.map((s) => s.value)).toEqual([null, 4, 3, 2]);
    expect(steps.map((s) => s.step)).toEqual([1, 10, 100, 1000]);
  });

  it('caps the finest step at the price decimals, and offers only it without a mid', () => {
    expect(aggregationSteps(1.2345, 2)[0].step).toBeCloseTo(0.01);
    expect(aggregationSteps(0, 3)).toEqual([{ value: null, step: 0.001 }]);
  });
});

describe('cumulative', () => {
  it('sums the size from the spread outwards, in coins or in USD', () => {
    const levels = [
      { px: 10, sz: 2, n: 1 },
      { px: 11, sz: 1, n: 1 },
    ];
    expect(cumulative(levels, 'coin').map((l) => l.total)).toEqual([2, 3]);
    expect(cumulative(levels, 'usd')).toEqual([
      { px: 10, sz: 20, total: 20 },
      { px: 11, sz: 11, total: 31 },
    ]);
  });
});
