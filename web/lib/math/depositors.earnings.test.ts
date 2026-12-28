import { describe, expect, it } from 'vitest';

import { holderEarnings, type HolderEvent } from './depositors.ts';

const points = [
  { time: 0, sharePrice: 1, nav: 0, earned: 0 },
  { time: 10, sharePrice: 1.1, nav: 0, earned: 0 },
  { time: 20, sharePrice: 1.2, nav: 0, earned: 0 },
  { time: 30, sharePrice: 1.0, nav: 0, earned: 0 },
];

describe('holderEarnings', () => {
  it('is share value minus net contributions at each point', () => {
    const events: HolderEvent[] = [
      { time: 0, kind: 'in', account: '0xA', usd: 100 },
      { time: 0, kind: 'shares', from: '0x0', to: '0xa', shares: 100 },
      // Withdraws half at 1.2: gets 60 out.
      { time: 15, kind: 'shares', from: '0xa', to: '0x0', shares: 50 },
      { time: 15, kind: 'out', account: '0xa', usd: 55 },
    ];
    const mine = holderEarnings(points, events, '0xA').map((p) => Number(p.earned.toFixed(6)));
    // t0: 100−100=0; t10: 110−100=10; t20: 50×1.2 − (100−55) = 15; t30: 50 − 45 = 5.
    expect(mine).toEqual([0, 10, 15, 5]);
  });

  it('counts fee shares the leader is minted as earnings', () => {
    const events: HolderEvent[] = [
      { time: 0, kind: 'in', account: '0xl', usd: 100 },
      { time: 0, kind: 'shares', from: '0x0', to: '0xl', shares: 100 },
      { time: 10, kind: 'shares', from: '0x0', to: '0xl', shares: 2 },
    ];
    expect(holderEarnings(points, events, '0xl')[1].earned).toBeCloseTo(102 * 1.1 - 100);
  });

  it('is empty for someone who never held the vault', () => {
    expect(holderEarnings(points, [], '0xb')).toEqual([]);
  });
});
