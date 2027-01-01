import { describe, expect, it } from 'vitest';

import { DEPOSIT, followDeposit } from './useDiscoverTop';

const at = (...values: number[]) => values.map((value, time) => ({ time, value }));

describe('followDeposit', () => {
  it('follows the deposit to now and to its low on the way', () => {
    expect(followDeposit(at(2, 1.5, 3))).toEqual({ now: 1.5 * DEPOSIT, low: 0.75 * DEPOSIT });
  });

  it('has nothing to follow under two points or from a start at zero', () => {
    expect(followDeposit(at(1))).toBeNull();
    expect(followDeposit(at(0, 1))).toBeNull();
  });
});
