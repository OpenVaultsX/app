import { describe, expect, it } from 'vitest';

import type { HolderEvent } from '@/lib/math/depositors';

import { dailyFlows, exposureNow, leaderFeeShares, newDepositorsSince, sizeChange, sizeLine } from './studio';

const DAY = 86_400;
const NOW = Date.UTC(2026, 11, 25, 12) / 1000;
const LEADER = '0x00000000000000000000000000000000000000aa';
const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b1';
const ZERO = '0x0000000000000000000000000000000000000000';

describe('daily flows', () => {
  it('buckets deposits and withdrawals by UTC day, oldest first, dropping older items', () => {
    const rows = dailyFlows(
      [
        { kind: 'deposit', time: NOW - 60, amount: 5_000_000n },
        { kind: 'withdrawal', time: NOW - DAY, amount: 2_000_000n },
        { kind: 'deposit', time: NOW - 10 * DAY, amount: 9_000_000n },
        { kind: 'paid', time: NOW, amount: 1_000_000n },
      ],
      NOW,
      3,
    );
    expect(rows.map((r) => [r.in, r.out])).toEqual([
      [0, 0],
      [0, 2],
      [5, 0],
    ]);
    expect(rows[2].start).toBe(Date.UTC(2026, 11, 25) / 1000);
  });
});

describe('leader fee shares', () => {
  it('counts transfers from holders to the leader only', () => {
    const events: HolderEvent[] = [
      { time: 1, kind: 'shares', from: ZERO, to: LEADER, shares: 100 },
      { time: 2, kind: 'shares', from: A, to: LEADER, shares: 2 },
      { time: 3, kind: 'shares', from: B, to: A, shares: 7 },
      { time: 4, kind: 'shares', from: B, to: LEADER.toUpperCase().replace('0X', '0x'), shares: 1.5 },
    ];
    expect(leaderFeeShares(events, LEADER)).toBe(3.5);
  });
});

describe('exposure', () => {
  it('adds counted resting orders to positions and divides by the NAV', () => {
    expect(exposureNow(2_000, 1_000, 1_000)).toEqual({ used: 3_000, ofNav: 3 });
    expect(exposureNow(0, 0, 0).ofNav).toBeNull();
  });
});

describe('new depositors', () => {
  it('counts first deposits since a time, leaving out the leader and later top-ups', () => {
    const events: HolderEvent[] = [
      { time: NOW - 40 * DAY, kind: 'in', account: A, usd: 100 },
      { time: NOW - 2 * DAY, kind: 'in', account: A, usd: 50 },
      { time: NOW - 3 * DAY, kind: 'in', account: B, usd: 100 },
      { time: NOW - DAY, kind: 'in', account: LEADER, usd: 500 },
    ];
    expect(newDepositorsSince(events, LEADER, NOW - 7 * DAY)).toBe(1);
    expect(newDepositorsSince(events, LEADER, NOW - 60 * DAY)).toBe(2);
    expect(newDepositorsSince(events, LEADER, NOW - 60 * DAY, [B])).toBe(1);
  });
});

describe('size line', () => {
  // A vault created five days before NOW with a sample every six hours.
  const born = NOW - 5 * DAY;
  const points = Array.from({ length: 21 }, (_, i) => ({ time: born + i * 6 * 3600, value: 1000 + i * 10 }));

  it('starts a period longer than the record at the first sample', () => {
    for (const days of [7, 30, 90]) {
      const line = sizeLine(points, NOW, days);
      expect(line).toEqual(points);
      expect(sizeChange(line, 1200)).toBeCloseTo(0.2, 12);
    }
  });

  it('carries the size at the left edge into a shorter period', () => {
    const line = sizeLine(points, NOW, 1);
    expect(line[0]).toEqual({ time: NOW - DAY, value: points[16].value });
    expect(line.at(-1)).toEqual(points[20]);
    expect(line).toHaveLength(5);
  });

  it('keeps two points of daily samples and thins a dense record', () => {
    const daily = [0, 1, 2, 3, 4].map((d) => ({ time: born + d * DAY, value: 1000 + d }));
    expect(sizeLine(daily, NOW, 1)).toHaveLength(1);
    expect(sizeLine(daily, NOW, 1, 1010)).toEqual([daily[4], { time: NOW, value: 1010 }]);
    expect(sizeLine(daily, NOW, 7, 1010)).toEqual([...daily, { time: NOW, value: 1010 }]);
    const dense = Array.from({ length: 5000 }, (_, i) => ({ time: NOW - 5000 * 60 + i * 60, value: i }));
    const line = sizeLine(dense, NOW, 7);
    expect(line.length).toBeLessThanOrEqual(401);
    expect(line.at(-1)).toEqual(dense.at(-1));
  });

  it('gives no line and no change without samples', () => {
    expect(sizeLine([], NOW, 30)).toEqual([]);
    expect(sizeChange([], 1000)).toBeNull();
  });
});
