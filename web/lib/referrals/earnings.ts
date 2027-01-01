import { sharedConstants as C } from '@/lib/contracts/generated/constants';
import { YEAR } from '@/lib/math/thresholds';

/**
 * What a referral code brings its owner, by the contracts' own rules (ReferralRouter, VaultFactory.referralShares,
 * OpenVaultHolders._deposit, OpenVaultBase._payPerformanceFee, OpenVaultOps._chargeTradeFee): the figures
 * the /referrals calculator shows. Pure: the terms come in as read live, nothing here is a fee.
 */

/** The platform's terms a referrer's income depends on, as the hooks read them (usePlatformFees, usePlatformTunables,
 *  useReferralTerms). */
export type ReferralTerms = {
  /** Referrers' shares of the platform's part of each fee, in bps of that part (VaultFactory.referralShares). */
  creationShareBps: number;
  entryShareBps: number;
  perfShareBps: number;
  tradeShareBps: number;
  /** The platform's fee on deposits, in millionths (100 = 0.01%). */
  platformEntryFeePpm: number;
  /** The platform's part of a leader's performance fee, bps of that fee. */
  platformFeeShareBps: number;
  /** Public vaults: the platform's fee on a market order's notional, bps; the leader pays their share of it. */
  platformTradeFeeBps: number;
  /** The creation fee, in HYPE. */
  creationFeeHype: number;
  /** How long a binding lasts, seconds (ReferralRouter.referralDuration). */
  durationSeconds: number;
  /** How long a referred user pays no platform entry fee, seconds (ReferralRouter.refereeDiscount). */
  discountSeconds: number;
};

/** The example the calculator works out: whom the code brings and what they do. */
export type ReferralCase = {
  /** The code owner's audience: followers, and the percent of them who deposit. The depositors are counted from
   *  these two only (depositorsOf); there is no separate count to edit, so the two can never disagree. */
  followers: number;
  depositRatePct: number;
  /** Each depositor's deposit, USD, made when they come. */
  depositUsd: number;
  /** What their vaults make in a year, percent of the deposit. */
  returnPct: number;
  /** Those vaults' performance fee, percent of the profit. */
  performanceFeePct: number;
  leaders: number;
  /** Each leader's public vault: market orders a month, USD of notional (the order cap applies per order). */
  monthlyVolumeUsd: number;
  /** The leader's own part of their vault, percent of its shares. */
  leaderSharePct: number;
  /** HYPE in USD; null while unknown (the creation row then stays in HYPE). */
  hypeUsd: number | null;
};

/** The platform fees a referrer is paid a part of. In the order the table shows them. */
export const FEE_KINDS = ['performance', 'trading', 'creation', 'entry'] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

const BPS = Number(C.BPS);
const PPM = Number(C.PPM);
/** A month of the binding: a twelfth of a 365-day year, so the default binding is twelve months exactly. */
export const MONTH_SECONDS = YEAR / 12;

export type ReferralEarnings = {
  /** How many months the binding lasts: what the figures are counted over. */
  months: number;
  /** The depositors the audience gives (depositorsOf). */
  depositors: number;
  /** What each fee kind brings over the binding, USD. The creation fee's part is 0 while HYPE has no price. */
  byKind: Record<FeeKind, number>;
  /** The sum, USD, without the creation fee's part while HYPE has no price. */
  total: number;
  /** The creation fee's part in HYPE, for the row when there is no price. */
  creationHype: number;
  /** The steps of each row, so that they can be said in words. */
  steps: {
    /** The depositors' profit over the binding, USD, 0 on a loss; the leader's fee on it; the platform's part. */
    profit: number;
    performanceFee: number;
    platformPerf: number;
    /** The trading fee one leader's orders pay in a month, USD, and the leader's share of it. */
    monthlyTradeFee: number;
    /** The platform entry fee a deposit of `depositUsd` pays once the holiday is over, USD, and the referrer's part. */
    laterDepositFee: number;
    laterDepositPart: number;
    /** The first deposits fall in the holiday: nothing on them. */
    holiday: boolean;
  };
};

const share = (bps: number) => bps / BPS;

/** The depositors an audience gives: followers × the percent who deposit, in whole people; 0 for a negative or a
 *  half-typed (NaN) input. */
export function depositorsOf(example: Pick<ReferralCase, 'followers' | 'depositRatePct'>): number {
  const people = Math.round((example.followers * example.depositRatePct) / 100);
  return Number.isFinite(people) && example.followers > 0 && example.depositRatePct > 0 ? people : 0;
}

/**
 * What the code's owner is paid over one binding, counted as if everyone came on its first day: depositors withdraw
 * before it ends (the performance fee is paid then; the referrer's part only while the binding lasts), leaders trade
 * the same every month with shares that are not locked. The depositors' first deposits fall in the entry-fee holiday,
 * so no entry fee is paid on them, and none shared.
 */
export function referralEarnings(terms: ReferralTerms, example: ReferralCase): ReferralEarnings {
  const months = terms.durationSeconds / MONTH_SECONDS;
  const years = months / 12;
  const people = depositorsOf(example);
  const money = people * Math.max(0, example.depositUsd);

  const profit = Math.max(0, (money * example.returnPct * years) / 100);
  const performanceFee = (profit * example.performanceFeePct) / 100;
  const platformPerf = performanceFee * share(terms.platformFeeShareBps);
  const performance = platformPerf * share(terms.perfShareBps);

  const leaders = Math.max(0, example.leaders);
  const monthlyTradeFee =
    ((Math.max(0, example.monthlyVolumeUsd) * terms.platformTradeFeeBps) / BPS) * (example.leaderSharePct / 100);
  const trading = leaders * monthlyTradeFee * share(terms.tradeShareBps) * months;

  const creationHype = leaders * terms.creationFeeHype * share(terms.creationShareBps);
  const creation = example.hypeUsd === null ? 0 : creationHype * example.hypeUsd;

  const holiday = terms.discountSeconds > 0;
  const laterDepositFee = (Math.max(0, example.depositUsd) * terms.platformEntryFeePpm) / PPM;
  const laterDepositPart = laterDepositFee * share(terms.entryShareBps);
  const entry = holiday ? 0 : people * laterDepositPart;

  const byKind = { performance, trading, creation, entry };
  return {
    months,
    depositors: people,
    byKind,
    total: performance + trading + creation + entry,
    creationHype,
    steps: { profit, performanceFee, platformPerf, monthlyTradeFee, laterDepositFee, laterDepositPart, holiday },
  };
}

/**
 * What has been earned by `month` of the binding, per fee kind: the creation fee's part on day one, the rest as it
 * comes in, evenly, until the binding ends; nothing after.
 */
export function earnedBy(earnings: ReferralEarnings, month: number): Record<FeeKind, number> {
  const done = earnings.months > 0 ? Math.min(1, Math.max(0, month / earnings.months)) : 0;
  const { byKind } = earnings;
  return {
    performance: byKind.performance * done,
    trading: byKind.trading * done,
    creation: month >= 0 ? byKind.creation : 0,
    entry: byKind.entry * done,
  };
}

/** The example the calculator starts from: an account with 300,000 followers, 0.5% of whom deposit $2,000 each
 *  (1,500 depositors), and 50 leaders whose vaults each place $20,000,000 of market orders a month. An example to
 *  change, not a forecast: the page labels it so. */
export const EXAMPLE_CASE: Omit<ReferralCase, 'hypeUsd'> = {
  followers: 300_000,
  depositRatePct: 0.5,
  depositUsd: 2_000,
  returnPct: 40,
  performanceFeePct: 20,
  leaders: 50,
  monthlyVolumeUsd: 20_000_000,
  leaderSharePct: 20,
};
