import { describe, expect, it } from 'vitest';

import { depositorFigures, holderResults, median, resultOf, type HolderEvent } from './depositors.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const LEADER = '0x00000000000000000000000000000000000000aa';
const ALICE = '0x00000000000000000000000000000000000000a1';
const BOB = '0x00000000000000000000000000000000000000b0';

describe('resultOf', () => {
  it('is value + takenOut − putIn, and that over what was put in (gross), never over the net flow (B6)', () => {
    // Put 1 000 in, took 900 out, 150 left: made 50 on 1 000 (+5 %), not 50 on the 100 left (+50 %).
    expect(resultOf(150, 1000, 900)).toEqual({ earned: 50, pct: 0.05 });
    expect(resultOf(0, 0, 0)).toEqual({ earned: 0, pct: null });
  });
});

describe('holderResults', () => {
  const events: HolderEvent[] = [
    // The leader's seed: USDC in and shares minted, like a deposit, on the leader's own row.
    { time: 1, kind: 'in', account: LEADER, usd: 100 },
    { time: 1, kind: 'shares', from: ZERO, to: LEADER, shares: 100 },
    { time: 2, kind: 'in', account: ALICE, usd: 90 },
    { time: 2, kind: 'shares', from: ZERO, to: ALICE, shares: 90 },
    { time: 3, kind: 'in', account: BOB, usd: 240 },
    { time: 3, kind: 'shares', from: ZERO, to: BOB, shares: 200 },
    { time: 4, kind: 'shares', from: BOB, to: ZERO, shares: 100 },
    { time: 4, kind: 'out', account: BOB, usd: 120 },
  ];

  it('leaves the leader out of the depositors but keeps the seed as put in on the leader’s own row', () => {
    expect(holderResults(events, 1.1, LEADER).map((r) => r.account)).toEqual([BOB, ALICE]);
    const leader = holderResults(events, 1.1, '').find((r) => r.account === LEADER)!;
    expect(leader.putIn).toBe(100);
    expect(leader.earned).toBeCloseTo(10);
  });

  it('values each holder at the price and takes the result over what they put in', () => {
    const [bob, alice] = holderResults(events, 1.1, LEADER);
    expect(bob).toMatchObject({ shares: 100, putIn: 240, takenOut: 120, since: 3 });
    expect(bob.earned).toBeCloseTo(-10);
    expect(bob.result).toBeCloseTo(-10 / 240);
    expect(alice.earned).toBeCloseTo(9);
    expect(alice.result).toBeCloseTo(0.1);
  });

  it('keeps leavers and fee-share holders only when asked', () => {
    const left: HolderEvent[] = [
      ...events,
      { time: 5, kind: 'shares', from: ALICE, to: ZERO, shares: 90 },
      { time: 5, kind: 'out', account: ALICE, usd: 105 },
    ];
    expect(holderResults(left, 1.1, LEADER).map((r) => r.account)).toEqual([BOB]);
    const withLeft = holderResults(left, 1.1, LEADER, [], { left: true });
    expect(withLeft.find((r) => r.account === ALICE)).toMatchObject({ shares: 0, value: 0, earned: 15 });
  });
});

describe('depositorFigures and median', () => {
  it('counts holders in profit and takes the median result over put-in', () => {
    const f = depositorFigures([
      { earned: 10, result: 0.1 },
      { earned: -5, result: -0.05 },
      { earned: 2, result: 0.02 },
    ]);
    expect(f.inProfit).toBeCloseTo(2 / 3);
    expect(f.median).toBeCloseTo(0.02);
    expect(depositorFigures([])).toEqual({ inProfit: null, median: null });
  });

  it('keeps a holder without a put-in out of the median but in the in-profit share', () => {
    const f = depositorFigures([
      { earned: 10, result: null },
      { earned: -5, result: -0.05 },
    ]);
    expect(f.inProfit).toBe(0.5);
    expect(f.median).toBe(-0.05);
  });

  it('median: the middle value, or the mean of the two middle ones', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
