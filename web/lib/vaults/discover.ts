import { sharedConstants, vaultConstants } from '@/lib/contracts/generated/constants';
import { windowed } from '@/lib/performance/metrics';
import { sameAddress } from '@/lib/utils/address';

import { DAY, WEEK, type GapField, type VaultMode, type VaultStats } from './stats';

/**
 * The rules behind Discover, as plain functions over VaultStats: the risk level, the vault of the week, the ranked
 * lists and the filters. Every one of them is stated on the page next to what it picks.
 */

/** Risk level 0 (no record yet) to 4, from the worst fall from a peak: under 5% low, under 12% medium, under 25%
 *  high, otherwise very high. */
export type RiskLevel = 0 | 1 | 2 | 3 | 4;
export const RISK_STEPS = [0.05, 0.12, 0.25] as const;

export function riskLevel(vault: Pick<VaultStats, 'maxDrawdown' | 'ageDays'>): RiskLevel {
  const dd = vault.maxDrawdown;
  if (!vault.ageDays || dd === null || dd <= 0) return 0;
  return dd < RISK_STEPS[0] ? 1 : dd < RISK_STEPS[1] ? 2 : dd < RISK_STEPS[2] ? 3 : 4;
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
  vault.depositors === null ? '—' : `${vault.depositors}${vault.depositorsCapped ? '+' : ''}`;

/** One of our vaults led by `address` (Hyperliquid's own vaults never count as the wallet's). */
export const isLedBy = (vault: Pick<VaultStats, 'mode' | 'leader'>, address: string | undefined) =>
  vault.mode !== 'hyperliquid' && sameAddress(vault.leader, address);

/** Our vaults `address` leads, in list order; none without a wallet. */
export const ledBy = (vaults: readonly VaultStats[], address: string | undefined) =>
  address ? vaults.filter((v) => isLedBy(v, address)) : [];

/** The vaults of a list of lowercase addresses (saved, compared), in that order; unknown ones are left out. */
export const pickVaults = (vaults: readonly VaultStats[], addresses: readonly string[]) =>
  addresses.flatMap((a) => vaults.find((v) => v.address.toLowerCase() === a) ?? []);

/** Vaults Discover lists at all: every vault but the mainnet test cases (they have their own tab). */
export const discoverable = (vaults: readonly VaultStats[]) => vaults.filter((v) => !v.testCase);

/** Vaults that compete in the ranked lists: ours and Hyperliquid's, running, not test cases. */
export const listable = (vaults: readonly VaultStats[]) => vaults.filter((v) => !v.stopped && !v.testCase);

/** The month Discover ranks on: the span of the 30-day return and drawdown, and the record a vault needs first. */
export const MONTH_DAYS = 30;

/** Least value in a vault before it can be vault of the week or top this month, so a tiny vault's lucky month does
 *  not lead the page. */
export const RANKED_MIN_TVL = 10_000;

/** Fall from the peak over the last 30 days, the span every vault is scored on (VaultStats.monthDrawdown: ours from the
 *  share price, Hyperliquid's from the PnL index); null when the adapter could not measure it. */
export const monthDrawdown = (v: Pick<VaultStats, 'monthDrawdown'>): number | null => v.monthDrawdown ?? null;

/** Fall-from-peak floor in the vault-of-the-week score, so a vault that never fell does not divide by zero. */
export const VOTW_MIN_DRAWDOWN = 0.01;
export const VOTW_MIN_DAYS = 90;

/** Vault of the week: the best 30-day return per point of 30-day drawdown among vaults (ours and Hyperliquid's)
 *  running 90 days or more, holding at least RANKED_MIN_TVL, with a positive month and a measured 30-day drawdown.
 *  Null when none qualifies. */
export function vaultOfTheWeek(vaults: readonly VaultStats[]): VaultStats | null {
  const score = (v: VaultStats) => (v.month ?? 0) / Math.max(monthDrawdown(v) ?? 0, VOTW_MIN_DRAWDOWN);
  const candidates = listable(vaults).filter(
    (v) =>
      (v.ageDays ?? 0) >= VOTW_MIN_DAYS &&
      v.tvl >= RANKED_MIN_TVL &&
      v.month !== null &&
      v.month > 0 &&
      monthDrawdown(v) !== null,
  );
  return candidates.sort((a, b) => score(b) - score(a) || b.tvl - a.tvl)[0] ?? null;
}

/** The periods Discover can measure a vault over: the last 24 hours, 7 days, 30 days, or the whole record. */
export type Period = 'day' | 'week' | 'month' | 'all';
export const PERIODS: readonly Period[] = ['day', 'week', 'month', 'all'];
/** Length of each period in seconds (null: the whole record) and in whole days of record a vault needs first. */
export const PERIOD_SECONDS: Record<Period, number | null> = {
  day: DAY,
  week: WEEK,
  month: MONTH_DAYS * DAY,
  all: null,
};
export const PERIOD_DAYS: Record<Period, number> = { day: 1, week: 7, month: MONTH_DAYS, all: 0 };
/** The VaultStats figure (and gap reason) behind each period. */
export const PERIOD_FIELD: Record<Period, Extract<GapField, 'day' | 'week' | 'month' | 'sinceLaunch'>> = {
  day: 'day',
  week: 'week',
  month: 'month',
  all: 'sinceLaunch',
};

/** A vault's return over `period`: every period is the change of the same PnL index (stats.ts `returnOverWindow`),
 *  whichever kind of vault; null where the adapter could not measure it (`gapOf(v, PERIOD_FIELD[period])` says why). */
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
  (v.ageDays ?? 0) >= PERIOD_DAYS[period] && periodReturn(v, period) !== null;

export const hasMonth = (v: VaultStats) => hasPeriod(v, 'month');

/** Top this month: the six best 30-day returns among vaults with a month of record and at least RANKED_MIN_TVL. */
export const topThisMonth = (vaults: readonly VaultStats[], count = 6) =>
  listable(vaults)
    .filter((v) => hasMonth(v) && v.tvl >= RANKED_MIN_TVL)
    .sort((a, b) => (b.month ?? 0) - (a.month ?? 0))
    .slice(0, count);

export type CuratedKey = 'top' | 'steady' | 'skin' | 'fresh';
export const CURATED_KEYS: readonly CuratedKey[] = ['top', 'steady', 'skin', 'fresh'];

/** The curated lists: best month; smallest drawdown among vaults of 60+ days not losing this month; highest leader
 *  stake; under 100 days, newest first. */
export function curated(vaults: readonly VaultStats[], key: CuratedKey, count = 8): VaultStats[] {
  const list = listable(vaults);
  const age = (v: VaultStats) => v.ageDays ?? 0;
  switch (key) {
    case 'top':
      return topThisMonth(vaults, count);
    case 'steady':
      return list
        .filter((v) => age(v) >= 60 && (v.month ?? -1) >= 0 && v.maxDrawdown !== null)
        .sort((a, b) => (a.maxDrawdown ?? 0) - (b.maxDrawdown ?? 0))
        .slice(0, count);
    case 'skin':
      return list
        .filter((v) => v.leaderStake !== null)
        .sort((a, b) => (b.leaderStake ?? 0) - (a.leaderStake ?? 0))
        .slice(0, count);
    case 'fresh':
      return list
        .filter((v) => v.ageDays !== null && age(v) < 100)
        .sort((a, b) => age(a) - age(b))
        .slice(0, count);
  }
}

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
