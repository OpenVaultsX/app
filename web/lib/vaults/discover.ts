import { sharedConstants, vaultConstants } from '@/lib/contracts/generated/constants';
import { sameAddress } from '@/lib/utils/address';

import { DAY, type VaultStats } from './stats';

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

/** Fall from the peak over the last 30 days. Hyperliquid's stats give only the month's drawdown, so every vault is
 *  scored on the same span: ours from the share-price history (the whole-record drawdown when there is none). */
export function monthDrawdown(v: Pick<VaultStats, 'mode' | 'maxDrawdown' | 'history'>): number | null {
  if (v.mode === 'hyperliquid') return v.maxDrawdown;
  const end = v.history.at(-1)?.time;
  if (end === undefined) return v.maxDrawdown;
  let peak = 0;
  let worst = 0;
  for (const p of v.history) {
    if (p.time < end - MONTH_DAYS * DAY || p.value <= 0) continue;
    peak = Math.max(peak, p.value);
    worst = Math.max(worst, 1 - p.value / peak);
  }
  return worst;
}

/** Fall-from-peak floor in the vault-of-the-week score, so a vault that never fell does not divide by zero. */
export const VOTW_MIN_DRAWDOWN = 0.01;
export const VOTW_MIN_DAYS = 90;

/** Vault of the week: the best 30-day return per point of 30-day drawdown among vaults (ours and Hyperliquid's)
 *  running 90 days or more, holding at least RANKED_MIN_TVL, with a positive month. Null when none qualifies. */
export function vaultOfTheWeek(vaults: readonly VaultStats[]): VaultStats | null {
  const score = (v: VaultStats) => (v.month ?? 0) / Math.max(monthDrawdown(v) ?? 0, VOTW_MIN_DRAWDOWN);
  const candidates = listable(vaults).filter(
    (v) => (v.ageDays ?? 0) >= VOTW_MIN_DAYS && v.tvl >= RANKED_MIN_TVL && v.month !== null && v.month > 0,
  );
  return candidates.sort((a, b) => score(b) - score(a) || b.tvl - a.tvl)[0] ?? null;
}

export const hasMonth = (v: VaultStats) => (v.ageDays ?? 0) >= MONTH_DAYS && v.month !== null;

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

export type DiscoverOrder = 'month' | 'drawdown' | 'stake' | 'age';

export type DiscoverFilter = {
  order: DiscoverOrder;
  /** Worst fall from a peak allowed, in percent (the slider: 2 to 40, 40 means any). */
  maxDrawdownPct: number;
  /** Least leader stake, in percent. */
  minStakePct: number;
  /** Least days of record. */
  minAgeDays: number;
  api: boolean;
  hyperliquid: boolean;
  stopped: boolean;
};

export const DEFAULT_FILTER: DiscoverFilter = {
  order: 'month',
  maxDrawdownPct: 40,
  minStakePct: 0,
  minAgeDays: 0,
  api: true,
  hyperliquid: true,
  stopped: false,
};

/** Slider ends: at the top end the drawdown filter lets everything through. */
export const DRAWDOWN_SLIDER = { min: 2, max: 40 } as const;
export const STAKE_SLIDER = { min: 0, max: 30 } as const;
export const AGE_STEPS = [0, 60, 120, 200] as const;

/** A vault passes when it meets every filter; a figure it does not have passes the filters on that figure only at
 *  their loosest setting. */
export function passes(vault: VaultStats, f: DiscoverFilter): boolean {
  if (!f.hyperliquid && vault.mode === 'hyperliquid') return false;
  if (!f.api && vault.mode === 'api') return false;
  if (!f.stopped && vault.stopped) return false;
  if (f.maxDrawdownPct < DRAWDOWN_SLIDER.max && (vault.maxDrawdown ?? Infinity) * 100 > f.maxDrawdownPct) return false;
  if (f.minStakePct > 0 && (vault.leaderStake ?? -1) * 100 < f.minStakePct) return false;
  if (f.minAgeDays > 0 && (vault.ageDays ?? -1) < f.minAgeDays) return false;
  return true;
}

/** The order of the all-vaults list; vaults without the figure go last, ties to the larger vault. */
export function orderVaults(vaults: readonly VaultStats[], order: DiscoverOrder): VaultStats[] {
  const key = (v: VaultStats): number | null => {
    switch (order) {
      case 'month':
        return v.stopped ? null : v.month;
      case 'drawdown':
        return v.maxDrawdown === null ? null : -v.maxDrawdown;
      case 'stake':
        return v.leaderStake;
      case 'age':
        return v.ageDays;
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

/** Table columns that sort, by their VaultStats field. */
export type TableSort = 'month' | 'maxDrawdown' | 'leaderStake' | 'ageDays' | 'tvl' | 'feeBps';

export function sortTable(vaults: readonly VaultStats[], key: TableSort, ascending: boolean): VaultStats[] {
  return [...vaults].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return ascending ? x - y : y - x;
  });
}
