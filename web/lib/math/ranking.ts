import { depositsRefused, type DepositState } from './deposits.ts';
import { hasRecord } from './record.ts';
import { FRESH_MIN_DAYS, RANKED_MIN_TVL, VOTW_MIN_DAYS, VOTW_MIN_DRAWDOWN } from './thresholds.ts';

/**
 * The ranked panels' rules (Discover, the indexer's `rankings` answer), as plain functions over the figures every
 * vault carries. Every rule is stated on the page next to what it picks:
 *  - vault of the week: 30-day return ÷ max(30-day max drawdown, 5 %), among vaults with 90+ days of record and
 *    $10K+ TVL, running, protocol vaults left out (HLP and its strategies: Hyperliquid's own, not a leader's);
 *  - top this month: the best 30-day returns among vaults with a month of record and $10K+ TVL;
 *  - the "Choose a leader" sets: Top (best 30-day return, as Top this month), Steadiest (lowest 30-day drawdown among
 *    vaults with a positive month), Most skin (highest leader stake), New (youngest with 7+ days of record and $10K+).
 * Every panel offers a deposit, so a vault that refuses deposits or is closed (`math/deposits`) is in none of them;
 * one whose flags are not read yet stays (its Deposit control is disabled until they are).
 * Ties break on the address, so equal figures never swap.
 */

export type Rankable = {
  address: string;
  kind: 'hyperliquid' | 'public' | 'api';
  /** Hyperliquid's `relationship.type` ('parent', 'child', 'normal'); null for our vaults. */
  relationship: string | null;
  stopped: boolean;
  /** Left out of every ranking (a mainnet test case, say). */
  excluded?: boolean;
  /** Whether a deposit would go through (`math/deposits`); refused and closed vaults are in no ranked panel. */
  depositState?: DepositState;
  tvl: number;
  ageDays: number | null;
  /** 7-day return (the "This week" list); optional: the older callers rank on the month only. */
  week?: number | null;
  month: number | null;
  monthDrawdown: number | null;
  maxDrawdown: number | null;
  leaderStake: number | null;
};

/** Hyperliquid's own vaults: HLP (`parent`) and its internal strategies (`child`). A leader's vault is `normal`. */
export const isProtocolVault = (v: Pick<Rankable, 'kind' | 'relationship'>): boolean =>
  v.kind === 'hyperliquid' && (v.relationship === 'parent' || v.relationship === 'child');

/** Whether a vault competes in the ranked lists at all: running, not excluded, not refusing deposits. */
export const competes = (v: Pick<Rankable, 'stopped' | 'excluded' | 'depositState'>): boolean =>
  !v.stopped && !v.excluded && !depositsRefused(v.depositState);

/** Vaults that compete in the ranked lists (`competes`). */
export const listable = <T extends Rankable>(vaults: readonly T[]): T[] => vaults.filter(competes);

/** A comparator with the address as the last word, so equal figures keep one order. */
export const withTieBreak =
  <T extends { address: string }>(compare: (a: T, b: T) => number) =>
  (a: T, b: T) =>
    compare(a, b) || a.address.toLowerCase().localeCompare(b.address.toLowerCase());

/** 30-day return per point of 30-day drawdown, the drawdown floored at VOTW_MIN_DRAWDOWN; null without both figures. */
export function votwScore(month: number | null, monthDrawdown: number | null): number | null {
  if (month === null || monthDrawdown === null) return null;
  return month / Math.max(monthDrawdown, VOTW_MIN_DRAWDOWN);
}

/** Whether a vault can be vault of the week at all (its score is then `votwScore`). */
export function votwEligible(v: Rankable): boolean {
  return (
    competes(v) &&
    !isProtocolVault(v) &&
    (v.ageDays ?? 0) >= VOTW_MIN_DAYS &&
    v.tvl >= RANKED_MIN_TVL &&
    v.month !== null &&
    v.month > 0 &&
    v.monthDrawdown !== null
  );
}

/** The vault's score when eligible, else null (what the indexer stores as the `votw` sort key). */
export const votwOf = (v: Rankable): number | null => (votwEligible(v) ? votwScore(v.month, v.monthDrawdown) : null);

export function vaultOfTheWeek<T extends Rankable>(vaults: readonly T[]): T | null {
  const candidates = vaults.filter(votwEligible);
  return candidates.sort(withTieBreak((a, b) => (votwOf(b) ?? 0) - (votwOf(a) ?? 0) || b.tvl - a.tvl))[0] ?? null;
}

/** Whether a vault has a month of record and a measured 30-day return. */
export const hasMonth = (v: Pick<Rankable, 'ageDays' | 'month'>): boolean =>
  hasRecord(v.ageDays, 'month') && v.month !== null;

export const topMonthEligible = (v: Rankable): boolean => competes(v) && hasMonth(v) && v.tvl >= RANKED_MIN_TVL;

export function topThisMonth<T extends Rankable>(vaults: readonly T[], count = 6): T[] {
  return vaults
    .filter(topMonthEligible)
    .sort(withTieBreak((a, b) => (b.month ?? 0) - (a.month ?? 0) || b.tvl - a.tvl))
    .slice(0, count);
}

/** Whether a vault has a week of record and a measured 7-day return. */
export const hasWeek = (v: Pick<Rankable, 'ageDays' | 'week'>): boolean =>
  hasRecord(v.ageDays, 'week') && v.week !== null && v.week !== undefined;

export const topWeekEligible = (v: Rankable): boolean => competes(v) && hasWeek(v) && v.tvl >= RANKED_MIN_TVL;

/** This week: the best 7-day returns among vaults with a week of record and at least RANKED_MIN_TVL. */
export function topThisWeek<T extends Rankable>(vaults: readonly T[], count = 6): T[] {
  return vaults
    .filter(topWeekEligible)
    .sort(withTieBreak((a, b) => (b.week ?? 0) - (a.week ?? 0) || b.tvl - a.tvl))
    .slice(0, count);
}

export type CuratedKey = 'top' | 'steady' | 'skin' | 'fresh';
export const CURATED_KEYS: readonly CuratedKey[] = ['top', 'steady', 'skin', 'fresh'];

export function curated<T extends Rankable>(vaults: readonly T[], key: CuratedKey, count = 8): T[] {
  const list = listable(vaults);
  const age = (v: T) => v.ageDays ?? 0;
  switch (key) {
    case 'top':
      return topThisMonth(vaults, count);
    case 'steady':
      return list
        .filter((v) => hasMonth(v) && (v.month ?? 0) > 0 && v.monthDrawdown !== null)
        .sort(withTieBreak((a, b) => (a.monthDrawdown ?? 0) - (b.monthDrawdown ?? 0) || b.tvl - a.tvl))
        .slice(0, count);
    case 'skin':
      return list
        .filter((v) => v.leaderStake !== null)
        .sort(withTieBreak((a, b) => (b.leaderStake ?? 0) - (a.leaderStake ?? 0) || b.tvl - a.tvl))
        .slice(0, count);
    case 'fresh':
      return list
        .filter((v) => v.ageDays !== null && age(v) >= FRESH_MIN_DAYS && v.tvl >= RANKED_MIN_TVL)
        .sort(withTieBreak((a, b) => age(a) - age(b) || b.tvl - a.tvl))
        .slice(0, count);
  }
}

/** Everything the ranked panels show, from one list. */
export function rankings<T extends Rankable>(
  vaults: readonly T[],
): { votw: T | null; topMonth: T[]; choose: Record<CuratedKey, T[]> } {
  return {
    votw: vaultOfTheWeek(vaults),
    topMonth: topThisMonth(vaults),
    choose: {
      top: curated(vaults, 'top'),
      steady: curated(vaults, 'steady'),
      skin: curated(vaults, 'skin'),
      fresh: curated(vaults, 'fresh'),
    },
  };
}
