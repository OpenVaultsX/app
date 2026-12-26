import { describe, expect, it } from 'vitest';

import { inRange, toBps, toWhole } from './admin';

describe('admin inputs', () => {
  it('reads percentages and whole numbers', () => {
    expect(toBps('0.05%')).toBe(5);
    expect(toBps('3')).toBe(300);
    expect(toWhole('30')).toBe(30);
    expect(toWhole('2.5')).toBeNull();
    expect(toWhole('')).toBeNull();
  });

  it('keeps a value only within the contract bounds', () => {
    expect(inRange(300, 100, 500)).toBe(300);
    expect(inRange(600, 100, 500)).toBeNull();
    expect(inRange(5_000_000n, 1_000_000n, 100_000_000n)).toBe(5_000_000n);
    expect(inRange(null, 0, 1)).toBeNull();
  });
});
