import type { HolderEvent } from '@/lib/math/depositors';
import { dailyBuckets } from '@/lib/math/flows';

import { flowRowsOf } from './stats';

/**
 * The leader studio's figures as plain functions over a vault's event log (lib/hooks/useVaultHistory): daily flows,
 * new depositors, the fee the leader was paid in shares, and exposure against the vault's cap.
 */

/** Deposits and withdrawals (USD) per UTC day over the last `days`, oldest first (lib/math/flows `dailyBuckets`);
 *  the seed is the leader's stake, not a flow, so it is not in. */
export const dailyFlows = (
  activity: readonly { kind: string; time: number; amount: bigint }[],
  now: number,
  days: number,
): { start: number; in: number; out: number }[] => dailyBuckets(flowRowsOf(activity), now, days);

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

/** Exposure the contract checks (positions plus counted resting orders) against the cap, in times the NAV. */
export function exposureNow(
  positionsUsd: number,
  restingUsd: number,
  nav: number,
): { used: number; ofNav: number | null } {
  const used = positionsUsd + restingUsd;
  return { used, ofNav: nav > 0 ? used / nav : null };
}
