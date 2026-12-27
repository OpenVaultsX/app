import type { Address } from 'viem';

import { returnOver } from '@/lib/performance/metrics';
import { historyFromPortfolio, portfolioWindows, type PortfolioPeriod } from '@/lib/performance/portfolio';

import type { ListedVault } from '../listing';
import { DAY, returnOverWindow, WEEK, windowDrawdown, type GapField, type GapReason, type VaultStats } from '../stats';

/**
 * The one place a native Hyperliquid vault becomes VaultStats. Two Hyperliquid sources feed it:
 *  - the stats file (stats-data.hyperliquid.xyz/<Network>/vaults, `fromHyperliquid` in listing.ts): name, leader,
 *    TVL, APR, creation time and the relationship, for every vault at once;
 *  - vaultDetails (info API, one call per vault): the portfolio history, followers, leader share and commission,
 *    whether deposits are open.
 * Each VaultStats field has one definition here (documented on the type in stats.ts); a figure the sources do not
 * give stays null with a reason in `gaps`.
 */

/** vaultDetails lists at most this many followers, its "Leader" entry included (live reads, knowledge V14). */
export const FOLLOWERS_CAP = 100;
/** The 30 days Discover ranks on. */
const MONTH = 30 * DAY;

/** The parts of vaultDetails the adapter reads. */
export type HyperliquidDetailsInput = {
  apr: number;
  portfolio: [string, PortfolioPeriod][];
  followers: readonly { user: string; vaultEquity: string; allTimePnl: string }[];
  leaderFraction: number;
  leaderCommission: number;
  allowDeposits: boolean;
};

/** What vaultDetails adds to a vault's stats-file row. */
export type HyperliquidDetailFigures = {
  /** The stitched PnL index (historyFromPortfolio), oldest first: the line the vault page charts. */
  history: { time: number; value: number }[];
  /** USD: the latest account value in the portfolio history. */
  tvl: number;
  /** Time-weighted returns of the PnL index over the last 24 hours, 7 days and 30 days (stats.ts
   *  `returnOverWindow`): the same definition as our vaults' (adapters/ours.ts). */
  day: number | null;
  week: number | null;
  month: number | null;
  /** Hyperliquid's own APR (`vaultDetails.apr`), kept only as a secondary figure for the vault page. */
  apr: number | null;
  sinceLaunch: number | null;
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  depositors: number;
  depositorsCapped: boolean;
  /** Null when the follower list is capped (the 100 listed are the largest, not a fair sample). */
  inProfit: number | null;
  leaderStake: number;
  feeBps: number;
  depositsClosed: boolean;
};

/** Hyperliquid's lock-up after each deposit: 4 days for HLP (the only 'parent' vault), 1 day for leaders' vaults
 *  (knowledge V1; every follower's `lockupUntil − vaultEntryTime` is at least that, V14). */
export const hyperliquidLockupSeconds = (relationship: 'normal' | 'parent' | 'child' | string) =>
  (relationship === 'parent' ? 4 : 1) * DAY;

/** Followers who have money in, the leader's own entry left out. */
const depositorsOf = (followers: HyperliquidDetailsInput['followers']) =>
  followers.filter((f) => f.user !== 'Leader' && Number(f.vaultEquity) > 0);

/**
 * The 30-day return every vault is ranked on (Discover, vault of the week, top this month): the change of the PnL index
 * (historyFromPortfolio, a time-weighted return from the account's `portfolio`) over the last 30 days. The same function
 * serves our vaults (adapters/ours.ts), so the two kinds compare like with like; Hyperliquid's APR × 30 / 365 is a
 * different figure (Hyperliquid's own method) and is no longer ranked on.
 */
export function monthReturn(points: readonly { time: number; sharePrice: number }[]): number | null {
  if (points.length < 2) return null;
  return returnOver(points as { time: number; sharePrice: number; nav: number; earned: number }[], MONTH);
}

/** Every figure vaultDetails gives, on VaultStats' definitions. */
export function hyperliquidDetailFigures(details: HyperliquidDetailsInput): HyperliquidDetailFigures {
  const { windows } = portfolioWindows(details.portfolio);
  const points = historyFromPortfolio({ allTime: windows.allTime, month: windows.month, week: windows.week });
  const history = points.map((p) => ({ time: p.time, value: p.sharePrice }));
  const first = history[0]?.value;
  const last = history.at(-1)?.value;
  let peak = 0;
  let worst = 0;
  for (const p of history) {
    peak = Math.max(peak, p.value);
    if (peak > 0) worst = Math.max(worst, 1 - p.value / peak);
  }
  const listed = depositorsOf(details.followers);
  const capped = details.followers.length >= FOLLOWERS_CAP;
  return {
    history,
    tvl: points.at(-1)?.nav ?? 0,
    day: returnOverWindow(history, DAY),
    week: returnOverWindow(history, WEEK),
    month: monthReturn(points),
    apr: Number.isFinite(details.apr) ? details.apr : null,
    sinceLaunch: history.length >= 2 && first && last !== undefined ? last / first - 1 : null,
    maxDrawdown: history.length >= 2 ? worst : null,
    monthDrawdown: windowDrawdown(history, MONTH),
    depositors: listed.length,
    depositorsCapped: capped,
    inProfit:
      capped || listed.length === 0 ? null : listed.filter((f) => Number(f.allTimePnl) > 0).length / listed.length,
    leaderStake: details.leaderFraction,
    feeBps: Math.round(details.leaderCommission * 10_000),
    depositsClosed: !details.allowDeposits,
  };
}

/** What the vault page knows without the stats file: vaultDetails' own identity fields. */
export type HyperliquidIdentity = {
  address: Address;
  name: string;
  leader: Address;
  relationship: 'normal' | 'parent' | 'child' | string;
};

/** How far vaultDetails has got for a vault. */
export type DetailsState = { status: 'ready'; figures: HyperliquidDetailFigures } | { status: 'loading' | 'error' };

/**
 * A Hyperliquid vault as VaultStats, from its stats-file row (`row`, null when the stats file has not loaded: the
 * vault page) and its vaultDetails (`details`). `now`: unix seconds, for the age.
 */
export function hyperliquidStats(
  identity: HyperliquidIdentity,
  row: ListedVault | null,
  details: DetailsState,
  now: number,
  mine?: number,
): VaultStats {
  const f = details.status === 'ready' ? details.figures : null;
  const pending: GapReason = details.status === 'error' ? 'unavailable' : 'loading';
  const tvl = row?.tvl ?? f?.tvl ?? 0;
  const createdAt = row?.createdAt ?? null;
  const gaps: Partial<Record<GapField, GapReason>> = {
    sharePrice: 'hlNoShares',
    medianResult: 'hlNotGiven',
    flowDay: 'hlNotGiven',
    ageDays: row ? 'hlNotGiven' : 'loading',
    day: f ? 'noRecord' : pending,
    week: f ? 'noRecord' : pending,
    month: f ? 'noRecord' : pending,
  };
  if (f) {
    if (f.depositorsCapped) gaps.inProfit = 'hlCapped';
    else if (f.inProfit === null) gaps.inProfit = 'noRecord';
    for (const key of ['sinceLaunch', 'maxDrawdown', 'monthDrawdown', 'history'] as const) gaps[key] = 'noRecord';
  } else {
    for (const key of [
      'sinceLaunch',
      'maxDrawdown',
      'monthDrawdown',
      'history',
      'leaderStake',
      'depositors',
      'inProfit',
      'feeBps',
    ] as const)
      gaps[key] = pending;
  }
  return {
    address: identity.address,
    name: identity.name.trim() || identity.address,
    leader: identity.leader,
    mode: 'hyperliquid',
    stopped: false,
    depositsClosed: f?.depositsClosed ?? false,
    tvl,
    sharePrice: null,
    day: f?.day ?? null,
    week: f?.week ?? null,
    month: f?.month ?? null,
    sinceLaunch: f?.sinceLaunch ?? null,
    maxDrawdown: f?.maxDrawdown ?? null,
    monthDrawdown: f?.monthDrawdown ?? null,
    createdAt,
    ageDays: createdAt !== null ? Math.max(0, Math.floor((now - createdAt) / DAY)) : null,
    leaderStake: f?.leaderStake ?? null,
    leaderStakeUsd: f ? f.leaderStake * tvl : null,
    depositors: f?.depositors ?? null,
    depositorsCapped: f?.depositorsCapped,
    inProfit: f?.inProfit ?? null,
    medianResult: null,
    feeBps: f?.feeBps ?? null,
    lockupSeconds: hyperliquidLockupSeconds(identity.relationship),
    markets: null,
    exposureCapBps: null,
    history: f?.history ?? [],
    flowDay: null,
    mine,
    profile: null,
    gaps,
  };
}

/** The identity of a stats-file row. */
export const identityOf = (row: ListedVault): HyperliquidIdentity => ({
  address: row.address,
  name: row.name,
  leader: row.leader,
  relationship: row.tags.includes('protocol') ? 'parent' : 'normal',
});
