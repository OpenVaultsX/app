import { describe, expect, it } from 'vitest';

import { sharePriceFigure } from './sharePrice';

describe('share price figure', () => {
  const day = [
    { time: 0, value: 1.6 },
    { time: 3_600, value: 1.7 },
  ];

  it('takes the contract price and measures the 24-hour change to it', () => {
    const f = sharePriceFigure(1.76, day);
    expect(f.value).toBe(1.76);
    expect(f.dayChange).toBeCloseTo(0.1, 12);
  });

  it('falls back to the line without a contract read', () => {
    const f = sharePriceFigure(null, day);
    expect(f.value).toBe(1.7);
    expect(f.dayChange).toBeCloseTo(0.0625, 12);
  });

  it('gives a price with no change for a single point and nothing without either', () => {
    expect(sharePriceFigure(1.02, [])).toEqual({ value: 1.02, dayChange: null });
    expect(sharePriceFigure(1.02, undefined)).toEqual({ value: 1.02, dayChange: null });
    expect(sharePriceFigure(null, undefined)).toEqual({ value: null, dayChange: null });
  });
});
