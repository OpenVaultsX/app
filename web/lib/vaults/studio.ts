import type { HolderEvent } from '@/lib/performance/mine';
import { usdcToNumber } from '@/lib/utils/format';

import { DAY } from './stats';

/**
 * The leader studio's figures as plain functions over a vault's event log (lib/hooks/useVaultHistory): daily flows,
 * cohorts, the fee the leader was paid in shares, and exposure against the vault's cap.
 */

/** Deposits and withdrawals (USD) per day over the last `days`, oldest first; day i ends at the start of today + i+1. */
export function dailyFlows(
  activity: readonly { kind: string; time: number; amount: bigint }[],
  now: number,
  days: number,
): { start: number; in: number; out: number }[] {
  const today = Math.floor(now / DAY) * DAY;
  const first = today - (days - 1) * DAY;
  const rows = Array.from({ length: days }, (_, i) => ({ start: first + i * DAY, in: 0, out: 0 }));
  for (const item of activity) {
    const i = Math.floor((item.time - first) / DAY);
    if (i < 0 || i >= days) continue;
    if (item.kind === 'deposit' || item.kind === 'seed') rows[i].in += usdcToNumber(item.amount);
    if (item.kind === 'withdrawal') rows[i].out += usdcToNumber(item.amount);
  }
  return rows;
}

const isZero = (address: string) => /^0x0+$/.test(address);

/** Shares the leader received from holders as performance fees (transfers to the leader, not mints, not their own). */
export function leaderFeeShares(events: readonly HolderEvent[], leader: string): number {
  const me = leader.toLowerCase();
  return events.reduce(
    (sum, e) =>
      e.kind === 'shares' && e.to.toLowerCase() === me && !isZero(e.from) && e.from.toLowerCase() !== me
        ? sum + e.shares
        : sum,
    0,
  );
}

const monthStart = (time: number) => {
  const d = new Date(time * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
};
const addMonths = (start: number, months: number) => {
  const d = new Date(start * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1) / 1000;
};

/** When each depositor (the leader and `skip` left out) first put USDC in, by lowercase address. */
function firstDeposits(events: readonly HolderEvent[], leader: string, skip: readonly string[]): Map<string, number> {
  const excluded = new Set([leader, ...skip].map((a) => a.toLowerCase()));
  const first = new Map<string, number>();
  for (const e of [...events].sort((a, b) => a.time - b.time)) {
    if (e.kind !== 'in') continue;
    const who = e.account.toLowerCase();
    if (!excluded.has(who) && !first.has(who)) first.set(who, e.time);
  }
  return first;
}

/** Depositors whose first deposit came at or after `since` (unix seconds). */
export function newDepositorsSince(
  events: readonly HolderEvent[],
  leader: string,
  since: number,
  skip: readonly string[] = [],
): number {
  return [...firstDeposits(events, leader, skip).values()].filter((time) => time >= since).length;
}

export type Cohort = {
  /** Unix seconds of the first day (UTC) of the month the cohort first deposited in. */
  month: number;
  size: number;
  /** Share of the cohort still holding shares at the end of each month since (the last one: now). */
  still: number[];
};

/**
 * Depositors grouped by the month of their first deposit (the leader and `skip` left out), with the share of each
 * group still holding at the end of every month since, up to now. At most `months` cohorts, newest last.
 */
export function cohorts(
  events: readonly HolderEvent[],
  leader: string,
  now: number,
  months = 7,
  skip: readonly string[] = [],
): Cohort[] {
  const sorted = [...events].sort((a, b) => a.time - b.time);
  const first = firstDeposits(sorted, leader, skip);
  const balanceAt = (who: string, time: number) => {
    let shares = 0;
    for (const e of sorted) {
      if (e.time > time) break;
      if (e.kind !== 'shares') continue;
      if (e.from.toLowerCase() === who) shares -= e.shares;
      if (e.to.toLowerCase() === who) shares += e.shares;
    }
    return shares;
  };
  const current = monthStart(now);
  const groups = new Map<number, string[]>();
  for (const [who, time] of first) {
    const m = monthStart(time);
    groups.set(m, [...(groups.get(m) ?? []), who]);
  }
  return [...groups.keys()]
    .sort((a, b) => a - b)
    .slice(-months)
    .map((month) => {
      const members = groups.get(month) ?? [];
      const still: number[] = [];
      for (let k = 0; addMonths(month, k) <= current; k++) {
        const end = Math.min(addMonths(month, k + 1) - 1, now);
        still.push(members.filter((who) => balanceAt(who, end) > 1e-9).length / members.length);
      }
      return { month, size: members.length, still };
    });
}

/** Exposure the contract checks (positions plus counted resting orders) against the cap, in times the NAV. */
export function exposureNow(
  positionsUsd: number,
  restingUsd: number,
  nav: number,
): { used: number; ofNav: number | null } {
  const used = positionsUsd + restingUsd;
  return { used, ofNav: nav > 0 ? used / nav : null };
}
