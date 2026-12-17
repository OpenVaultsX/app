import { describe, expect, it } from 'vitest';

import { showcaseNumbers } from './showcase';

const DAY = 86_400;
const points = [
  { time: 0, sharePrice: 1, nav: 1000, earned: 0 },
  { time: 10 * DAY, sharePrice: 1.2, nav: 1200, earned: 200 },
  { time: 20 * DAY, sharePrice: 0.9, nav: 900, earned: -100 },
  { time: 40 * DAY, sharePrice: 1.1, nav: 1100, earned: 100 },
];
const base = {
  points,
  netAssets: 1_100_000_000n,
  empty: false,
  depositors: 3,
  leaderShares: 250n * 10n ** 18n,
  totalSupply: 1000n * 10n ** 18n,
  minLeaderShareBps: 500,
};

describe('showcaseNumbers', () => {
  it('computes the figures as the vault page does', () => {
    const n = showcaseNumbers(base);
    // 30 days back from day 40 lands on the day-10 sample: 1.1 / 1.2 - 1.
    expect(n.return30d).toBeCloseTo(1.1 / 1.2 - 1);
    expect(n.pnl).toBe(100);
    expect(n.value).toBe(1100);
    expect(n.depositors).toBe(3);
    expect(n.leaderStake).toBeCloseTo(0.25);
    expect(n.minLeaderShare).toBeCloseTo(0.05);
    expect(n.drawdown).toBeCloseTo(0.25);
    expect(n.historyDays).toBe(40);
  });

  it('hides returns of an empty vault but keeps its value', () => {
    const n = showcaseNumbers({ ...base, empty: true, netAssets: 5_000_000n });
    expect(n.return30d).toBeNull();
    expect(n.pnl).toBeNull();
    expect(n.drawdown).toBeNull();
    expect(n.value).toBe(5);
  });

  it('says unknown while the reads are loading', () => {
    const n = showcaseNumbers({ ...base, points: undefined, depositors: undefined, leaderShares: undefined });
    expect(n.return30d).toBeNull();
    expect(n.pnl).toBeNull();
    expect(n.depositors).toBeNull();
    expect(n.leaderStake).toBeNull();
    expect(n.historyDays).toBeNull();
  });
});
