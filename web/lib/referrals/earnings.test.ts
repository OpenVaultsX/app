import { describe, expect, it } from 'vitest';

import { earnedBy, EXAMPLE_CASE, MONTH_SECONDS, referralEarnings, type ReferralTerms } from './earnings';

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

describe('referralEarnings', () => {
  it('counts the depositors’ performance fee: profit, the leader’s fee, the platform’s part, the referrer’s share', () => {
    const e = referralEarnings(TERMS, { ...EXAMPLE_CASE, hypeUsd: 30 });
    // 10 × $10,000 at 20% a year over a 365-day binding: twelve months.
    expect(e.months).toBeCloseTo(12, 9);
    const profit = 100_000 * 0.2;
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
    // $1,000,000 × 0.01% × 20% leader share = $20 a month; 25% of it over 12 months (365 days).
    expect(e.steps.monthlyTradeFee).toBeCloseTo(20, 9);
    expect(e.byKind.trading).toBeCloseTo(20 * 0.25 * 12, 6);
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
    // $10,000 × 0.01% = $1; 25% of it.
    expect(e.steps.laterDepositFee).toBeCloseTo(1, 9);
    expect(e.steps.laterDepositPart).toBeCloseTo(0.25, 9);
  });

  it('shares the entry fee on every first deposit when there is no holiday', () => {
    const e = referralEarnings({ ...TERMS, discountSeconds: 0 }, { ...EXAMPLE_CASE, hypeUsd: 30 });
    expect(e.steps.holiday).toBe(false);
    expect(e.byKind.entry).toBeCloseTo(10 * 0.25, 9);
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
      depositors: -3,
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
