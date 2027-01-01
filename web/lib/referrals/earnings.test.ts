import { describe, expect, it } from 'vitest';

import { depositorsOf, earnedBy, EXAMPLE_CASE, MONTH_SECONDS, referralEarnings, type ReferralTerms } from './earnings';

/** The terms of contracts/deploy.env.example: 25% shares, 0.01% entry fee, 5% platform part, 0.01% trade fee. */
const TERMS: ReferralTerms = {
  creationShareBps: 2500,
  entryShareBps: 2500,
  perfShareBps: 2500,
  tradeShareBps: 2500,
  platformEntryFeePpm: 100,
  platformFeeShareBps: 500,
  platformTradeFeeBps: 1,
  creationFeeHype: 0.0015,
  durationSeconds: 365 * 86_400,
  discountSeconds: 30 * 86_400,
};

describe('depositorsOf', () => {
  it('counts followers × the percent who deposit, in whole people', () => {
    expect(depositorsOf({ followers: 300_000, depositRatePct: 0.5 })).toBe(1_500);
    expect(depositorsOf({ followers: 1_001, depositRatePct: 0.1 })).toBe(1);
    expect(depositorsOf({ followers: -5, depositRatePct: 1 })).toBe(0);
    expect(depositorsOf({ followers: 1_000, depositRatePct: -1 })).toBe(0);
  });
});

describe('the starting example with the mainnet terms', () => {
  it('gives about $3,000 of performance fee and $60,000 of trading fee over the 365-day binding', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    // 300,000 followers × 0.5% = 1,500 depositors × $2,000 = $3,000,000 at 40%: $1,200,000 profit; 20% fee
    // $240,000; the platform's 5% $12,000; the referrer's 25% $3,000.
    expect(e.depositors).toBe(1_500);
    expect(e.steps.profit).toBeCloseTo(1_200_000, 6);
    expect(e.byKind.performance).toBeCloseTo(3_000, 6);
    // 50 leaders × $20,000,000 × 0.01% × 20% own part = $400 a month each; 25% of it over 12 months: $60,000.
    expect(e.steps.monthlyTradeFee).toBeCloseTo(400, 9);
    expect(e.byKind.trading).toBeCloseTo(60_000, 6);
    // 50 × 0.0015 HYPE × 25% = 0.01875 HYPE; no entry fee in the 30-day holiday.
    expect(e.creationHype).toBeCloseTo(0.01875, 12);
    expect(e.byKind.entry).toBe(0);
    expect(e.total).toBeCloseTo(63_000 + 0.01875 * 30, 6);
  });
});

describe('referralEarnings', () => {
  it('counts the depositors’ performance fee: profit, the leader’s fee, the platform’s part, the referrer’s share', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    // 1,500 × $2,000 at 40% a year over a 365-day binding: twelve months.
    expect(e.months).toBeCloseTo(12, 9);
    const profit = 3_000_000 * 0.4;
    expect(e.steps.profit).toBeCloseTo(profit, 6);
    expect(e.steps.performanceFee).toBeCloseTo(profit * 0.2, 6);
    expect(e.steps.platformPerf).toBeCloseTo(profit * 0.2 * 0.05, 6);
    expect(e.byKind.performance).toBeCloseTo(profit * 0.2 * 0.05 * 0.25, 6);
  });

  it('pays nothing of a performance fee on a loss', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, returnPct: -10, hypeUsd: 30 });
    expect(e.steps.profit).toBe(0);
    expect(e.byKind.performance).toBe(0);
  });

  it('counts the trading fee on the leader’s share of each month’s orders, every month of the binding', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    // $20,000,000 × 0.01% × 20% leader share = $400 a month; 25% of it over 12 months (365 days), 50 leaders.
    expect(e.steps.monthlyTradeFee).toBeCloseTo(400, 9);
    expect(e.byKind.trading).toBeCloseTo(50 * 400 * 0.25 * 12, 6);
    expect(MONTH_SECONDS * 12).toBe(365 * 86_400);
  });

  it('prices the creation fee in HYPE until a price is known, then in USD', () => {
    const without = referralEarnings(TERMS, { ...EXAMPLE_CASE, leaders: 2, hypeUsd: null });
    expect(without.creationHype).toBeCloseTo(2 * 0.0015 * 0.25, 12);
    expect(without.byKind.creation).toBe(0);
    expect(without.total).toBeCloseTo(without.byKind.performance + without.byKind.trading, 9);
    const priced = referralEarnings(TERMS, { ...EXAMPLE_CASE, leaders: 2, hypeUsd: 40 });
    expect(priced.byKind.creation).toBeCloseTo(2 * 0.0015 * 0.25 * 40, 12);
    expect(priced.total).toBeCloseTo(
      priced.byKind.performance + priced.byKind.trading + priced.byKind.creation + priced.byKind.entry,
      9,
    );
  });

  it('shares no entry fee on first deposits made in the holiday, and says what a later deposit brings', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    expect(e.steps.holiday).toBe(true);
    expect(e.byKind.entry).toBe(0);
    // $2,000 × 0.01% = $0.20; 25% of it.
    expect(e.steps.laterDepositFee).toBeCloseTo(0.2, 9);
    expect(e.steps.laterDepositPart).toBeCloseTo(0.05, 9);
  });

  it('shares the entry fee on every first deposit when there is no holiday', () => {
    const e = referralEarnings({ ...TERMS, discountSeconds: 0 }, { ...EXAMPLE_CASE, hypeUsd: 30 });
    expect(e.steps.holiday).toBe(false);
    expect(e.byKind.entry).toBeCloseTo(1_500 * 0.05, 9);
  });

  it('follows the binding: a shorter one earns for fewer months', () => {
    const half = referralEarnings(
      { ...TERMS, durationSeconds: TERMS.durationSeconds / 2 },
      { ...EXAMPLE_CASE, hypeUsd: 30 },
    );
    const full = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    expect(half.months).toBeCloseTo(full.months / 2, 9);
    expect(half.byKind.trading).toBeCloseTo(full.byKind.trading / 2, 9);
    expect(half.byKind.performance).toBeCloseTo(full.byKind.performance / 2, 9);
    expect(half.byKind.creation).toBe(full.byKind.creation);
  });

  it('never goes negative on odd input', () => {
    const e = referralEarnings(TERMS, {
      followers: -3,
      depositRatePct: 1,
      depositUsd: -100,
      returnPct: 20,
      performanceFeePct: 20,
      leaders: -1,
      monthlyVolumeUsd: -5,
      leaderSharePct: 20,
      hypeUsd: 30,
    });
    expect(Object.values(e.byKind).every((usd) => usd === 0)).toBe(true);
    expect(e.total).toBe(0);
  });
});

describe('earnedBy', () => {
  const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });

  it('has the creation fee on day one and the rest coming in evenly', () => {
    const start = earnedBy(e, 0);
    expect(start.creation).toBe(e.byKind.creation);
    expect(start.performance).toBe(0);
    expect(start.trading).toBe(0);
    const half = earnedBy(e, e.months / 2);
    expect(half.performance).toBeCloseTo(e.byKind.performance / 2, 9);
    expect(half.trading).toBeCloseTo(e.byKind.trading / 2, 9);
  });

  it('stops when the binding ends', () => {
    const end = earnedBy(e, e.months);
    const later = earnedBy(e, e.months + 6);
    expect(later).toEqual(end);
    expect(end.performance).toBe(e.byKind.performance);
  });

  it('has nothing before the start', () => {
    const before = earnedBy(e, -1);
    expect(Object.values(before).every((usd) => usd === 0)).toBe(true);
  });
});
