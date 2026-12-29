import { describe, expect, it } from 'vitest';

import { EMPTY_DRAFT } from '@/lib/create/draft';

import {
  EXAMPLE,
  inDollars,
  leaderYear,
  OTHERS,
  othersAt,
  roomForOthers,
  roundTop,
  type EarningTerms,
} from './forecast';

const usual: EarningTerms = { ...EMPTY_DRAFT, seedUsdc: 1000 };
const year = { ...EXAMPLE, platformShare: 0.05 };

/**
 * The contracts on a local chain: the leader's $1,000, others' deposits up to the sum given, the result on what is
 * traded, everyone leaves. The leader's fee and all they have at the end. The contracts also keep the platform's 0.01%
 * of a deposit, and Hyperliquid 1 USDC for opening the vault's account.
 *
 * Measured once by hand on the devnet with fixed prices (`FOLLOW_PRICES=0 ./scripts/devnet.sh`, the chain that
 * parity/vault.parity.ts drives), not by this suite: a vault created with the leader's $1,000 under the terms given,
 * deposits up to the sum, the result put on by moving the price of the vault's position, then every depositor and the
 * leader withdrawing. `fee` is what the leader's shares took in performance fee, `end` all the leader has afterwards.
 * Measure again when the contracts' fee, entry-fee or cash rules change.
 */
const MEASURED: [terms: Partial<EarningTerms>, others: number, resultPct: number, fee: number, end: number][] = [
  [{}, 50_000, 20, 1898.86, 3097.66],
  [{}, 18_800, 20, 713.97, 1912.77],
  [{ entryFeePct: 1 }, 50_000, 20, 1889.42, 3137.89],
  [{ liquidityBufferPct: 10 }, 50_000, 20, 1708.88, 2887.7],
  [{ performanceFeePct: 35, entryFeePct: 0.5, liquidityBufferPct: 20 }, 9_100, 45, 1083.5, 2458.26],
  [{ entryFeePct: 1, liquidityBufferPct: 5 }, 50_000, -20, 0, 842.71],
];

describe("the leader's year", () => {
  it('comes to what the contracts pay', () => {
    for (const [terms, others, resultPct, fee, end] of MEASURED) {
      const got = leaderYear({ ...usual, ...terms }, { others, resultPct, platformShare: 0.05 });
      expect(Math.abs(got.fee - got.platform - fee)).toBeLessThan(2.5);
      expect(Math.abs(1000 + got.total - end)).toBeLessThan(2.5);
    }
  });

  it('counts no more of the money of others than the minimum share lets in', () => {
    expect(roomForOthers(1000, 0)).toBe(Infinity);
    expect(roomForOthers(1000, 10)).toBeCloseTo(9000);
    const capped = leaderYear({ ...usual, minLeaderSharePct: 10 }, year);
    expect(capped.others).toBeCloseTo(9000);
    expect(capped.fee).toBeCloseTo(leaderYear(usual, { ...year, others: 9000 }).fee);
  });

  it('has no fee in a loss and nothing at all without money', () => {
    const loss = leaderYear(usual, { ...year, resultPct: -30 });
    expect(loss).toMatchObject({ others: 50_000, fee: 0, platform: 0, entry: 0 });
    expect([loss.profit, loss.own, loss.total].map(Math.round)).toEqual([-15_000, -300, -300]);
    expect(leaderYear({ ...usual, seedUsdc: 0 }, { ...year, others: 0 }).total).toBe(0);
  });

  it('goes from what depositors gain to the fee, the platform part of the fee and the gain on the own deposit', () => {
    expect(inDollars(leaderYear(usual, year))).toEqual({
      profit: 10_000,
      fee: 2000,
      platform: 100,
      own: 200,
      entry: 0,
      kept: 8000,
      income: 2100,
    });
    // An entry fee moves money from the depositors to those in before them; cash lowers the vault's return for all.
    const other = leaderYear({ ...usual, entryFeePct: 1, liquidityBufferPct: 10 }, year);
    expect(other.rate).toBeCloseTo(0.18);
    expect(other.own).toBeCloseTo(180);
    expect(other.entry).toBeGreaterThan(40);
    expect(other.profit + other.entry).toBeCloseTo(50_000 * 0.18);
    expect(other.total).toBeCloseTo(other.fee - other.platform + other.own + other.entry);
  });

  it('adds up in whole dollars as written, and has no minus zero', () => {
    for (const others of OTHERS)
      for (const resultPct of [-30, -1, 0, 7, 33, 60])
        for (const entryFeePct of [0, 0.35, 1]) {
          const exact = leaderYear({ ...usual, seedUsdc: 1234, entryFeePct }, { ...year, others, resultPct });
          const written = inDollars(exact);
          expect(written.income).toBe(written.fee - written.platform + written.own + written.entry);
          expect(Math.abs(written.income - exact.total)).toBeLessThanOrEqual(2);
          expect(Object.values(written).some((usd) => Object.is(usd, -0))).toBe(false);
        }
  });
});

describe("the example's scales", () => {
  it('goes through every amount of the slider and evenly between two', () => {
    const last = OTHERS.length - 1;
    OTHERS.forEach((usd, i) => expect(othersAt(i / last)).toBeCloseTo(usd));
    expect(othersAt(0.5 / last)).toBeCloseTo(OTHERS[1] / 2);
  });

  it('ends at a round amount the figure fits under', () => {
    expect([0, 100, 6_900, 38_200, 114_600, 2_100_000].map(roundTop)).toEqual([
      1, 100, 8_000, 40_000, 200_000, 3_000_000,
    ]);
  });
});
