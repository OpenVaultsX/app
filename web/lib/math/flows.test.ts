import { describe, expect, it } from 'vitest';

import { dailyBuckets, dayFlow, flowWindows, type FlowRow } from './flows.ts';
import { DAY, HOUR } from './thresholds.ts';

const NOW = 100 * DAY + 12 * HOUR;
const rows: FlowRow[] = [
  { time: NOW - 40 * DAY, usd: 1000, kind: 'seed' },
  { time: NOW - 20 * DAY, usd: 500, kind: 'in' },
  { time: NOW - 3 * DAY, usd: 200, kind: 'out' },
  { time: NOW - 2 * HOUR, usd: 50, kind: 'in' },
  { time: NOW - 10 * 60, usd: 25, kind: 'in' },
];

describe('flowWindows', () => {
  it('leaves the leader’s seed out of every window: it is the leader’s stake, not a deposit (D5)', () => {
    const w = flowWindows(rows, NOW);
    expect(w.all).toEqual({ inUsd: 575, outUsd: 200, netUsd: 375, deposits: 3, withdrawals: 1 });
    expect(w.month).toEqual({ inUsd: 575, outUsd: 200, netUsd: 375, deposits: 3, withdrawals: 1 });
    expect(w.week).toEqual({ inUsd: 75, outUsd: 200, netUsd: -125, deposits: 2, withdrawals: 1 });
    expect(w.day).toEqual({ inUsd: 75, outUsd: 0, netUsd: 75, deposits: 2, withdrawals: 0 });
    expect(w.hour).toEqual({ inUsd: 25, outUsd: 0, netUsd: 25, deposits: 1, withdrawals: 0 });
    expect(w.lastAt).toBe(NOW - 10 * 60);
  });

  it('counts the seed as a deposit only when asked', () => {
    expect(flowWindows(rows, NOW, { includeSeed: true }).all.inUsd).toBe(1575);
    expect(flowWindows(rows, NOW, { includeSeed: true }).all.deposits).toBe(4);
  });

  it('takes amounts as sizes whatever their sign (a ledger signs withdrawals from the vault’s side)', () => {
    expect(flowWindows([{ time: NOW, usd: -30, kind: 'out' }], NOW).day.outUsd).toBe(30);
  });

  it('nets the trailing 24 hours', () => {
    expect(dayFlow(rows, NOW)).toBe(75);
  });
});

describe('dailyBuckets', () => {
  it('buckets by UTC day, the last bucket today, the seed left out', () => {
    const buckets = dailyBuckets(rows, NOW, 4);
    expect(buckets.map((b) => b.start)).toEqual([97 * DAY, 98 * DAY, 99 * DAY, 100 * DAY]);
    expect(buckets[0]).toEqual({ start: 97 * DAY, in: 0, out: 200 });
    expect(buckets[3]).toEqual({ start: 100 * DAY, in: 75, out: 0 });
    expect(dailyBuckets(rows, NOW, 60, { includeSeed: true }).reduce((s, b) => s + b.in, 0)).toBe(1575);
  });
});
