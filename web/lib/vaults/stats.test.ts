import { describe, expect, it } from 'vitest';

import type { HolderEvent } from '@/lib/math/depositors';
import { dayFlow } from '@/lib/math/flows';
import { holdingsSeries } from '@/lib/math/holdings';
import { returnOver } from '@/lib/math/returns';

import { DAY, depositorFigures, flowRowsOf, holderResults, WEEK } from './stats';

const ZERO = '0x0000000000000000000000000000000000000000';
const LEADER = '0x00000000000000000000000000000000000000aa';
const ALICE = '0x00000000000000000000000000000000000000a1';
const BOB = '0x00000000000000000000000000000000000000b0';
const ROUTER = '0x00000000000000000000000000000000000000fe';

const events: HolderEvent[] = [
  { time: 1, kind: 'in', account: LEADER, usd: 100 },
  { time: 1, kind: 'shares', from: ZERO, to: LEADER, shares: 100 },
  { time: 2, kind: 'in', account: ALICE, usd: 100 },
  { time: 2, kind: 'shares', from: ZERO, to: ALICE, shares: 100 },
  { time: 3, kind: 'in', account: BOB, usd: 240 },
  { time: 3, kind: 'shares', from: ZERO, to: BOB, shares: 200 },
  // Bob takes half out at 1.2: 100 shares for 120 USDC.
  { time: 4, kind: 'shares', from: BOB, to: ZERO, shares: 100 },
  { time: 4, kind: 'out', account: BOB, usd: 120 },
  // Fee shares to the platform: never put USDC in.
  { time: 5, kind: 'shares', from: ALICE, to: ROUTER, shares: 1 },
];

describe('holderResults', () => {
  it('values each depositor at the price and leaves out the leader and fee recipients', () => {
    const results = holderResults(events, 1.1, LEADER);
    expect(results.map((r) => r.account)).toEqual([BOB, ALICE]);
    const [bob, alice] = results;
    // Bob: 100 shares × 1.1 + 120 out − 240 in = −10.
    expect(bob.earned).toBeCloseTo(-10);
    expect(bob.result).toBeCloseTo(-10 / 240);
    // Alice: 99 shares × 1.1 − 100 = 8.9.
    expect(alice.earned).toBeCloseTo(8.9);
    expect(alice.since).toBe(2);
  });

  it('counts depositors in profit and the median result', () => {
    const figures = depositorFigures(holderResults(events, 1.1, LEADER));
    expect(figures.inProfit).toBe(0.5);
    expect(figures.median).toBeCloseTo((8.9 / 100 - 10 / 240) / 2);
    expect(depositorFigures([])).toEqual({ inProfit: null, median: null });
  });
});

describe('dayFlow', () => {
  it('nets deposits and withdrawals of the last 24 hours', () => {
    const now = 100_000;
    const flow = dayFlow(
      flowRowsOf([
        { kind: 'seed', time: now - 15, amount: 1_000_000_000n },
        { kind: 'deposit', time: now - 10, amount: 5_000_000n },
        { kind: 'withdrawal', time: now - 20, amount: 2_000_000n },
        { kind: 'deposit', time: now - 90_000, amount: 9_000_000n },
        { kind: 'paid', time: now - 5, amount: 2_000_000n },
      ]),
      now,
    );
    // The seed is the leader's stake, not a flow (D5).
    expect(flow).toBe(3);
  });
});

describe('holdingsSeries', () => {
  it('scales each holding by its share price then over now', () => {
    const DAYS = 86_400;
    const now = 100 * DAYS;
    const series = holdingsSeries(
      [
        {
          usd: 110,
          history: [
            { time: now - 30 * DAYS, value: 1 },
            { time: now, value: 1.1 },
          ],
        },
      ],
      now,
      30,
      2,
    );
    expect(series[0]).toBeCloseTo(100);
    expect(series[1]).toBeCloseTo(110);
  });
});

describe('returnOver', () => {
  // An index sampled unevenly: weekly far back, then finer in the last days.
  const history = [
    { time: 0, value: 1 },
    { time: 7 * DAY, value: 1.1 },
    { time: 14 * DAY, value: 1.0 },
    { time: 20 * DAY, value: 1.25 },
    { time: 20.5 * DAY, value: 1.2 },
    { time: 21 * DAY, value: 1.32 },
  ];

  it('measures from the last point at or before the window start to the last point', () => {
    // 24 h back is day 20: the point there, not the one half a day later.
    expect(returnOver(history, { windowS: DAY })).toBeCloseTo(1.32 / 1.25 - 1, 12);
    // 7 days back is day 14: a point lies exactly on the edge and is the start.
    expect(returnOver(history, { windowS: WEEK })).toBeCloseTo(1.32 / 1.0 - 1, 12);
    // A window between samples takes the point before it.
    expect(returnOver(history, { windowS: 10 * DAY })).toBeCloseTo(1.32 / 1.1 - 1, 12);
  });

  it('takes the whole record for null, and has no figure for a window longer than the record (D4)', () => {
    expect(returnOver(history, { windowS: null })).toBeCloseTo(0.32, 12);
    expect(returnOver(history, { windowS: 30 * DAY })).toBeNull();
  });

  it('has no figure under two points or from a start at zero', () => {
    expect(returnOver([], { windowS: DAY })).toBeNull();
    expect(returnOver([{ time: 0, value: 1 }], { windowS: null })).toBeNull();
    expect(
      returnOver(
        [
          { time: 0, value: 0 },
          { time: DAY, value: 1 },
        ],
        { windowS: null },
      ),
    ).toBeNull();
  });
});
