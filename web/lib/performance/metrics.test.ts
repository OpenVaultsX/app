import { describe, expect, it } from 'vitest';

import { apr, cumulativeEarned, maxDrawdown, returnOver, windowed, type HistoryPoint } from './metrics';

const DAY = 86_400;
const point = (day: number, sharePrice: number, earned = 0): HistoryPoint => ({
  time: day * DAY,
  sharePrice,
  nav: 0,
  earned,
});

describe('vault metrics', () => {
  const points = [point(0, 1), point(10, 1.2), point(20, 0.9), point(30, 1.1)];

  it('returns over a window start at the price in force then', () => {
    expect(returnOver(points, 30 * DAY)).toBeCloseTo(0.1);
    expect(returnOver(points, 15 * DAY)).toBeCloseTo(1.1 / 1.2 - 1);
  });

  it('annualises the last 30 days without compounding', () => {
    expect(apr(points)).toBeCloseTo(0.1 * (365 / 30));
    expect(apr([point(0, 1), point(0.5, 1.01)])).toBeNull();
  });

  it('measures the deepest fall from a peak', () => {
    expect(maxDrawdown(points)).toBeCloseTo(0.25);
  });

  it('counts price moves times shares held, not deposits', () => {
    const earned = cumulativeEarned([
      { time: 0, sharePrice: 1, supply: 100, nav: 100 },
      // A deposit doubles supply and NAV at the same price: nothing earned.
      { time: DAY, sharePrice: 1, supply: 200, nav: 200 },
      { time: 2 * DAY, sharePrice: 1.1, supply: 200, nav: 220 },
    ]);
    expect(earned.map((p) => p.earned)).toEqual([0, 0, expect.closeTo(20)]);
  });

  it('opens a window at the value it had at its left edge', () => {
    const last7 = windowed(points, 7 * DAY);
    expect(last7[0]).toMatchObject({ time: 23 * DAY, sharePrice: 0.9 });
    expect(last7).toHaveLength(2);
  });
});

describe('cumulativeEarned after a large exit', () => {
  it('counts only the shares held through the interval', () => {
    const earned = cumulativeEarned([
      { time: 0, sharePrice: 1, supply: 1000, nav: 1000 },
      // Almost everyone left; a few cents over 0.001 shares put the price at 32.8.
      { time: 1, sharePrice: 32.8, supply: 0.001, nav: 0.0328 },
    ]);
    expect(earned.at(-1)!.earned).toBeCloseTo(0.0318, 4);
  });
});
