import { sharedConstants, vaultConstants } from '@/lib/contracts/generated/constants';
import {
  CURATED_KEYS,
  curated as rankCurated,
  type CuratedKey,
  hasMonth as rankHasMonth,
  isProtocolVault,
  type Rankable,
  topThisMonth as rankTop,
  topThisWeek as rankTopWeek,
  vaultOfTheWeek as rankVotw,
  votwOf,
} from '@/lib/math/ranking';
import { depositsRefused } from '@/lib/math/deposits';
import { hasRecord } from '@/lib/math/record';
import { riskLevel as riskOf, type RiskLevel } from '@/lib/math/risk';
import { windowed } from '@/lib/math/series';
import {
  MONTH_DAYS,
  PERIOD_DAYS,
  PERIOD_SECONDS,
  PERIODS,
  RANKED_MIN_TVL,
  RISK_STEPS,
  VOTW_MIN_DAYS,
  VOTW_MIN_DRAWDOWN,
  type Period,
} from '@/lib/math/thresholds';
import { sameAddress } from '@/lib/utils/address';
import { NUMBER_LOCALE } from '@/lib/utils/format';

import { rankableOf, type GapField, type VaultMode, type VaultStats } from './stats';

/**
 * The rules behind Discover, as plain functions over VaultStats: the risk level, the vault of the week, the ranked
 * lists and the filters. The rules themselves live in `lib/math` (ranking.ts, risk.ts, thresholds.ts), where the
 * indexer runs the same ones for its `rankings` answer; this file maps VaultStats onto them. Every one is stated on
 * the page next to what it picks.
 */

export {
  CURATED_KEYS,
  isProtocolVault,
  MONTH_DAYS,
  PERIOD_DAYS,
  PERIOD_SECONDS,
  PERIODS,
  RANKED_MIN_TVL,
  RISK_STEPS,
  VOTW_MIN_DAYS,
  VOTW_MIN_DRAWDOWN,
};
export type { CuratedKey, Period, RiskLevel };

export function riskLevel(vault: Pick<VaultStats, 'maxDrawdown' | 'ageDays'>): RiskLevel {
  return riskOf(vault.maxDrawdown, vault.ageDays);
}

/** What the contract caps a vault's exposure at: a multiple of its NAV, 'none' for a Public vault set to 50x (the
 *  check is skipped), 'offchain' for an API vault (the contract cannot see its trades), null when unknown. */
export function exposureCap(vault: Pick<VaultStats, 'mode' | 'exposureCapBps'>): number | 'none' | 'offchain' | null {
  if (vault.mode === 'api') return 'offchain';
  if (vault.mode !== 'public' || vault.exposureCapBps === null) return null;
  if (vault.exposureCapBps >= Number(sharedConstants.NO_EXPOSURE_CAP_BPS)) return 'none';
  return vault.exposureCapBps / Number(vaultConstants.BPS);
}

/** The leader stake bars (cards, factsheet, studio) are full at this share of the vault. */
export const STAKE_FULL = 0.4;

/** Depositors as a figure: "12", "100+" when Hyperliquid's list is capped, "—" when unknown. */
export const depositorsText = (vault: Pick<VaultStats, 'depositors' | 'depositorsCapped'>) =>
  vault.depositors === null
    ? '—'
    : `${vault.depositors.toLocaleString(NUMBER_LOCALE)}${vault.depositorsCapped ? '+' : ''}`;

/** One of our vaults led by `address` (Hyperliquid's own vaults never count as the wallet's). */
export const isLedBy = (vault: Pick<VaultStats, 'mode' | 'leader'>, address: string | undefined) =>
  vault.mode !== 'hyperliquid' && sameAddress(vault.leader, address);

/** Our vaults `address` leads, in list order; none without a wallet. */
export const ledBy = (vaults: readonly VaultStats[], address: string | undefined) =>
  address ? vaults.filter((v) => isLedBy(v, address)) : [];

/** The vaults of a list of lowercase addresses (saved, compared), in that order; unknown ones are left out. */
export const pickVaults = (vaults: readonly VaultStats[], addresses: readonly string[]) =>
  addresses.flatMap((a) => vaults.find((v) => v.address.toLowerCase() === a) ?? []);

/** Vaults Discover lists at all: every vault but the mainnet test cases (they have their own tab), drafts (nobody can
 *  deposit before the leader's start) and Hyperliquid vaults that refuse deposits (nobody can put money in; our own
 *  stay listed, stopped or not, for their holders). */
export const discoverable = (vaults: readonly VaultStats[]) =>
  vaults.filter((v) => !v.testCase && !v.draft && !(v.mode === 'hyperliquid' && depositsRefused(v.depositState)));

/** Vaults that compete in the ranked lists: ours and Hyperliquid's, running, not test cases, not drafts. */
export const listable = (vaults: readonly VaultStats[]) => vaults.filter((v) => !v.stopped && !v.testCase && !v.draft);

/** A VaultStats as the ranking rules read it, with the stats kept to map the result back. */
const rankable = (v: VaultStats): Rankable & { stats: VaultStats } => ({ ...rankableOf(v), stats: v });

/** The vault-of-the-week score of a vault, null when it does not qualify. */
export const votwScore = (v: VaultStats): number | null => votwOf(rankable(v));

/** Vault of the week (math/ranking): 30-day return ÷ max(30-day drawdown, 5 %), 90+ days, $10K+, running, protocol
 *  vaults (HLP and its strategies) left out. Null when none qualifies. */
export const vaultOfTheWeek = (vaults: readonly VaultStats[]): VaultStats | null =>
  rankVotw(vaults.map(rankable))?.stats ?? null;

/** The VaultStats figure (and gap reason) behind each period. */
export const PERIOD_FIELD: Record<Period, Extract<GapField, 'day' | 'week' | 'month' | 'sinceLaunch'>> = {
  day: 'day',
  week: 'week',
  month: 'month',
  all: 'sinceLaunch',
};

/** A vault's return over `period`: every period is the change of the same time-weighted line (math/returns),
 *  whichever kind of vault; null where the source could not measure it (`gapOf(v, PERIOD_FIELD[period])` says why). */
export const periodReturn = (
  v: Pick<VaultStats, 'day' | 'week' | 'month' | 'sinceLaunch'>,
  period: Period,
): number | null => v[PERIOD_FIELD[period]] ?? null;

/** The stretch of history a card charts: the span of its headline figure. The period (starting from the value at the
 *  window's left edge, so the line's change is the period's), or the whole record once the vault is stopped (its
 *  headline is then the final result since launch). The vault of the week and Top this month chart the month. */
export const heroSeries = (v: Pick<VaultStats, 'history' | 'stopped'>, period: Period = 'month') =>
  v.stopped ? v.history.slice() : windowed(v.history, PERIOD_SECONDS[period]);

/** Whether a vault has the record a period asks for and a measured return over it; under the record it is "New". */
export const hasPeriod = (v: VaultStats, period: Period) =>
  hasRecord(v.ageDays, period) && periodReturn(v, period) !== null;

export const hasMonth = (v: VaultStats) => rankHasMonth({ ageDays: v.ageDays, month: v.month });

/** Top this month: the six best 30-day returns among vaults with a month of record and at least RANKED_MIN_TVL. */
export const topThisMonth = (vaults: readonly VaultStats[], count = 6) =>
  rankTop(vaults.map(rankable), count).map((r) => r.stats);

/** This week: the six best 7-day returns among vaults with a week of record and at least RANKED_MIN_TVL. */
export const topThisWeek = (vaults: readonly VaultStats[], count = 6) =>
  rankTopWeek(vaults.map(rankable), count).map((r) => r.stats);

/** The curated lists: best month; smallest drawdown among vaults of 60+ days not losing this month; highest leader
 *  stake; under 100 days, newest first. */
export const curated = (vaults: readonly VaultStats[], key: CuratedKey, count = 8): VaultStats[] =>
  rankCurated(vaults.map(rankable), key, count).map((r) => r.stats);

/** Which kind of vault the list shows: every kind, or one of the three. */
export type VaultKind = 'all' | VaultMode;
export const VAULT_KINDS: readonly VaultKind[] = ['all', 'public', 'api', 'hyperliquid'];

/** The orders of the all-vaults list. `return` and `fall` read the chosen period: the best returns first, or the
 *  worst (the biggest falls) first; the rest are the vault's own figures. */
export type DiscoverOrder = 'return' | 'fall' | 'tvl' | 'stake' | 'drawdown' | 'age' | 'newest';
export const DISCOVER_ORDERS: readonly DiscoverOrder[] = [
  'return',
  'fall',
  'tvl',
  'stake',
  'drawdown',
  'age',
  'newest',
];

export type DiscoverFilter = {
  /** The period the returns, the headline figures and the card charts cover. */
  period: Period;
  order: DiscoverOrder;
  kind: VaultKind;
  /** Worst fall from a peak allowed, in percent (the slider: 2 to 40, 40 means any). */
  maxDrawdownPct: number;
  /** Least leader stake, in percent. */
  minStakePct: number;
  /** Least days of record. */
  minAgeDays: number;
  stopped: boolean;
};

export const DEFAULT_FILTER: DiscoverFilter = {
  period: 'month',
  order: 'return',
  kind: 'all',
  maxDrawdownPct: 40,
  minStakePct: 0,
  minAgeDays: 0,
  stopped: false,
};

/** Slider ends: at the top end the drawdown filter lets everything through. */
export const DRAWDOWN_SLIDER = { min: 2, max: 40 } as const;
export const STAKE_SLIDER = { min: 0, max: 30 } as const;
export const AGE_STEPS = [0, 60, 120, 200] as const;

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Whether a stored value is a filter this version understands (older shapes fall back to the defaults). */
export function isDiscoverFilter(value: unknown): value is DiscoverFilter {
  if (typeof value !== 'object' || value === null) return false;
  const f = value as Record<string, unknown>;
  return (
    PERIODS.includes(f.period as Period) &&
    DISCOVER_ORDERS.includes(f.order as DiscoverOrder) &&
    VAULT_KINDS.includes(f.kind as VaultKind) &&
    inRange(f.maxDrawdownPct, DRAWDOWN_SLIDER.min, DRAWDOWN_SLIDER.max) &&
    inRange(f.minStakePct, STAKE_SLIDER.min, STAKE_SLIDER.max) &&
    AGE_STEPS.includes(f.minAgeDays as (typeof AGE_STEPS)[number]) &&
    typeof f.stopped === 'boolean'
  );
}

/** A vault passes when it meets every filter; a figure it does not have passes the filters on that figure only at
 *  their loosest setting. */
export function passes(vault: VaultStats, f: DiscoverFilter): boolean {
  if (f.kind !== 'all' && vault.mode !== f.kind) return false;
  if (!f.stopped && vault.stopped) return false;
  if (f.maxDrawdownPct < DRAWDOWN_SLIDER.max && (vault.maxDrawdown ?? Infinity) * 100 > f.maxDrawdownPct) return false;
  if (f.minStakePct > 0 && (vault.leaderStake ?? -1) * 100 < f.minStakePct) return false;
  if (f.minAgeDays > 0 && (vault.ageDays ?? -1) < f.minAgeDays) return false;
  return true;
}

/** How many vaults each kind chip would list: the other filters applied, the kind chip itself not. */
export function kindCounts(vaults: readonly VaultStats[], f: DiscoverFilter): Record<VaultKind, number> {
  const counts: Record<VaultKind, number> = { all: 0, public: 0, api: 0, hyperliquid: 0 };
  for (const v of vaults) {
    if (!passes(v, { ...f, kind: 'all' })) continue;
    counts.all++;
    counts[v.mode]++;
  }
  return counts;
}

/** The return a running vault is ranked on over `period`; a stopped vault's final result is not a period figure. */
const rankedReturn = (v: VaultStats, period: Period) => (v.stopped ? null : periodReturn(v, period));

/** The order of the all-vaults list; vaults without the figure go last, ties to the larger vault. */
export function orderVaults(vaults: readonly VaultStats[], order: DiscoverOrder, period: Period): VaultStats[] {
  const key = (v: VaultStats): number | null => {
    switch (order) {
      case 'return':
        return rankedReturn(v, period);
      case 'fall': {
        const r = rankedReturn(v, period);
        return r === null ? null : -r;
      }
      case 'tvl':
        return v.tvl;
      case 'stake':
        return v.leaderStake;
      case 'drawdown':
        return v.maxDrawdown === null ? null : -v.maxDrawdown;
      case 'age':
        return v.ageDays;
      case 'newest':
        return v.ageDays === null ? null : -v.ageDays;
    }
  };
  return [...vaults].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return b.tvl - a.tvl;
    if (x === null) return 1;
    if (y === null) return -1;
    return y - x || b.tvl - a.tvl;
  });
}

/** Table columns that sort: `return` over the chosen period, the rest by their VaultStats field. */
export type TableSort = 'return' | 'maxDrawdown' | 'leaderStake' | 'ageDays' | 'tvl' | 'feeBps';

export function sortTable(
  vaults: readonly VaultStats[],
  key: TableSort,
  ascending: boolean,
  period: Period,
): VaultStats[] {
  const value = (v: VaultStats) => (key === 'return' ? rankedReturn(v, period) : v[key]);
  return [...vaults].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return ascending ? x - y : y - x;
  });
}
