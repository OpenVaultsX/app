import type { Address } from 'viem';

import { depositState } from '@/lib/math/deposits';
import { bpsOfFraction } from '@/lib/math/fees';
import { lineFigures } from '@/lib/math/figures';
import { lastAccountValue, pnlIndex, type PortfolioPeriod } from '@/lib/math/portfolio';
import { votwOf } from '@/lib/math/ranking';
import { ageDays as ageDaysOf } from '@/lib/math/record';
import type { Point } from '@/lib/math/series';
import { DAY } from '@/lib/math/thresholds';

import type { ListedVault } from '../listing';
import { rankableOf, type GapField, type GapReason, type VaultStats } from '../stats';

/**
 * The one place a native Hyperliquid vault becomes VaultStats when the indexer is not answering (the direct path).
 * Two Hyperliquid sources feed it:
 *  - the stats file (stats-data.hyperliquid.xyz/<Network>/vaults, `fromHyperliquid` in listing.ts): name, leader,
 *    TVL, APR, creation time and the relationship, for every vault at once;
 *  - vaultDetails (info API, one call per vault): the portfolio history, followers, leader share and commission,
 *    whether deposits are open.
 * Every figure is `lib/math` over those reads, the same functions the indexer runs; a figure the sources do not give
 * stays null with a reason in `gaps`.
 */

/** vaultDetails lists at most this many followers, its "Leader" entry included (live reads, knowledge V14). */
export const FOLLOWERS_CAP = 100;

/** The parts of vaultDetails the adapter reads. */
export type HyperliquidDetailsInput = {
  apr: number;
  portfolio: [string, PortfolioPeriod][];
  followers: readonly { user: string; vaultEquity: string; allTimePnl: string }[];
  leaderFraction: number;
  leaderCommission: number;
  allowDeposits: boolean;
  /** Absent in older fixtures: read as not known. */
  isClosed?: boolean;
};

/** What vaultDetails adds to a vault's stats-file row. */
export type HyperliquidDetailFigures = {
  /** The PnL index (math/portfolio `pnlIndex`), oldest first: the line the vault page charts. */
  history: Point[];
  /** USD: the latest account value in the portfolio history. */
  tvl: number;
  /** Time-weighted returns of the PnL index over the last 24 hours, 7 days and 30 days (math/returns). */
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
  /** The flags as vaultDetails gave them (`math/deposits` reads them beside the leader and the relationship). */
  allowDeposits: boolean;
  isClosed: boolean | null;
};

/** Hyperliquid's lock-up after each deposit: 4 days for HLP (the only 'parent' vault), 1 day for leaders' vaults
 *  (knowledge V1; every follower's `lockupUntil − vaultEntryTime` is at least that, V14). */
export const hyperliquidLockupSeconds = (relationship: 'normal' | 'parent' | 'child' | string) =>
  (relationship === 'parent' ? 4 : 1) * DAY;

/** Followers who have money in, the leader's own entry left out. */
const depositorsOf = (followers: HyperliquidDetailsInput['followers']) =>
  followers.filter((f) => f.user !== 'Leader' && Number(f.vaultEquity) > 0);

/** Every figure vaultDetails gives, on VaultStats' definitions. */
export function hyperliquidDetailFigures(details: HyperliquidDetailsInput): HyperliquidDetailFigures {
  const history = pnlIndex(details.portfolio);
  const figures = lineFigures(history);
  const listed = depositorsOf(details.followers);
  const capped = details.followers.length >= FOLLOWERS_CAP;
  return {
    history,
    // The vault as Hyperliquid reports it (`allTime`: a parent's children included, B1), else the perp account's own.
    tvl: lastAccountValue(details.portfolio, ['allTime', 'perpAllTime']) ?? 0,
    day: figures.day,
    week: figures.week,
    month: figures.month,
    apr: Number.isFinite(details.apr) ? details.apr : null,
    sinceLaunch: figures.all,
    maxDrawdown: figures.maxDrawdown,
    monthDrawdown: figures.monthDrawdown,
    depositors: listed.length,
    depositorsCapped: capped,
    inProfit:
      capped || listed.length === 0 ? null : listed.filter((f) => Number(f.allTimePnl) > 0).length / listed.length,
    leaderStake: details.leaderFraction,
    feeBps: bpsOfFraction(details.leaderCommission),
    depositsClosed: !details.allowDeposits,
    allowDeposits: details.allowDeposits,
    isClosed: typeof details.isClosed === 'boolean' ? details.isClosed : null,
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
  // The verdict from what is read: the stats file lists open vaults only (`isClosed` false for a row); `allowDeposits`
  // comes with vaultDetails, so until it answers the state is unknown, and a protocol-led vault is refused at once.
  const verdict = depositState({
    kind: 'hyperliquid',
    address: identity.address,
    leader: identity.leader,
    relationship: identity.relationship,
    isClosed: f?.isClosed ?? (row ? false : null),
    allowDeposits: f?.allowDeposits ?? null,
  });
  const base: VaultStats = {
    address: identity.address,
    name: identity.name.trim() || identity.address,
    leader: identity.leader,
    mode: 'hyperliquid',
    relationship: identity.relationship,
    stopped: false,
    depositsClosed: f?.depositsClosed ?? false,
    depositState: verdict.state,
    depositReason: verdict.reason,
    tvl,
    sharePrice: null,
    day: f?.day ?? null,
    week: f?.week ?? null,
    month: f?.month ?? null,
    sinceLaunch: f?.sinceLaunch ?? null,
    maxDrawdown: f?.maxDrawdown ?? null,
    monthDrawdown: f?.monthDrawdown ?? null,
    createdAt,
    ageDays: ageDaysOf(createdAt, now),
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
    pnlMonth: row?.pnlMonth ?? null,
    mine,
    profile: null,
    gaps,
  };
  return { ...base, votw: votwOf(rankableOf(base)) };
}

/** The identity of a stats-file row. */
export const identityOf = (row: ListedVault): HyperliquidIdentity => ({
  address: row.address,
  name: row.name,
  leader: row.leader,
  relationship: row.tags.includes('protocol') ? 'parent' : 'normal',
});
