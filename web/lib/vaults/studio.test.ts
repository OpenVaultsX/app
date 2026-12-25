import { describe, expect, it } from 'vitest';

import type { HolderEvent } from '@/lib/performance/mine';

import { cohorts, dailyFlows, exposureNow, leaderFeeShares, newDepositorsSince } from './studio';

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

describe('cohorts', () => {
  it('groups by first-deposit month and tracks who still holds', () => {
    const nov = Date.UTC(2026, 10, 10) / 1000;
    const dec = Date.UTC(2026, 11, 3) / 1000;
    const events: HolderEvent[] = [
      { time: nov, kind: 'in', account: A, usd: 100 },
      { time: nov, kind: 'shares', from: ZERO, to: A, shares: 100 },
      { time: nov + 1, kind: 'in', account: B, usd: 50 },
      { time: nov + 1, kind: 'shares', from: ZERO, to: B, shares: 50 },
      { time: dec, kind: 'shares', from: B, to: ZERO, shares: 50 },
      { time: nov, kind: 'in', account: LEADER, usd: 1000 },
    ];
    const list = cohorts(events, LEADER, NOW);
    expect(list).toHaveLength(1);
    expect(list[0].month).toBe(Date.UTC(2026, 10, 1) / 1000);
    expect(list[0].size).toBe(2);
    expect(list[0].still).toEqual([1, 0.5]);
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
