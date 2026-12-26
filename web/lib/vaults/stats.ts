import type { Address } from 'viem';

import { maxDrawdown, returnOver, type HistoryPoint } from '@/lib/performance/metrics';
import type { HolderEvent } from '@/lib/performance/mine';
import { usdcToNumber } from '@/lib/utils/format';

/**
 * Every vault statistic the app shows (Discover, the sidebar, the vault page, the portfolio) has this one shape, so
 * where the numbers come from can change in one place (lib/hooks/useVaultStats). Today they are computed in the
 * browser from on-chain reads and the vault's event log; a field nobody can compute from those stays undefined or
 * null and the page shows "—" for it. Fractions are 0.05 for 5%; USD as numbers.
 */
export type VaultMode = 'public' | 'api' | 'hyperliquid';

/** What the leader wrote about the vault in VaultProfiles (their text, never a figure). */
export type LeaderProfile = {
  name: string;
  headline: string;
  pitch: string;
  /** An https:// or gateway address the browser can load, or null (the ink stands in). */
  avatar: string | null;
  accent: number;
};

export type VaultStats = {
  address: Address;
  name: string;
  leader: Address;
  mode: VaultMode;
  stopped: boolean;
  /** The contract would refuse a deposit now (stopped, or the leader at their minimum share). */
  depositsClosed: boolean;
  tvl: number;
  /** USDC per share; null for Hyperliquid vaults (they have no shares). */
  sharePrice: number | null;
  /** Share price change over 30 days and since creation. */
  month: number | null;
  sinceLaunch: number | null;
  /** Largest fall from a peak over the whole record, positive. */
  maxDrawdown: number | null;
  /** Unix seconds of creation, and whole days since. */
  createdAt: number | null;
  ageDays: number | null;
  /** The leader's own part of the vault (0..1) and its USD value. */
  leaderStake: number | null;
  leaderStakeUsd: number | null;
  /** People with money in, the leader not counted. `depositorsCapped`: "or more" (Hyperliquid lists 100 at most). */
  depositors: number | null;
  depositorsCapped?: boolean;
  /** Share of those depositors whose result is positive, and the median result (fraction of what they put in). */
  inProfit?: number | null;
  medianResult?: number | null;
  /** Performance fee in bps, lock-up in seconds. */
  feeBps: number | null;
  lockupSeconds: number | null;
  /** Markets listed at creation (labels); null when the vault does not list them (API and Hyperliquid vaults). */
  markets: string[] | null;
  /** Public vaults: most perp notional of all positions together, in bps of the NAV (≥ 500_000: no cap). */
  exposureCapBps: number | null;
  /** Share price (Hyperliquid: an index from its PnL) through time, oldest first. */
  history: { time: number; value: number }[];
  /** Net USD in (deposits − withdrawals) over the last 24 hours; null when unknown. */
  flowDay: number | null;
  /** USD the connected wallet has in it. */
  mine?: number;
  /** The leader's showcase text; null when they wrote none (or for Hyperliquid vaults). */
  profile?: LeaderProfile | null;
  /** A mainnet test-case vault (lib/config/testCases.ts): listed under Test cases, not in Discover. */
  testCase?: boolean;
};

/** The leader as cards show them: the profile's name, else the short address. */
export function leaderLabel(vault: Pick<VaultStats, 'leader' | 'profile'>, short: (address: string) => string): string {
  const name = vault.profile?.name.trim();
  return name ? name : short(vault.leader);
}

/** Seconds in a day. */
export const DAY = 86_400;

/** One holder at the end of the history: what their shares are worth and what they made. */
export type HolderResult = {
  account: Address;
  shares: number;
  value: number;
  /** USDC put in (gross) and taken out, and when they first came in. */
  putIn: number;
  takenOut: number;
  since: number;
  /** value + takenOut − putIn. */
  earned: number;
  /** earned over putIn. */
  result: number;
};

/**
 * Every holder's result at `price`, from the vault's share moves and USDC in and out. Holders who never put USDC in
 * (fee shares minted to the leader and the platform) and the leader are left out: they are not depositors.
 */
export function holderResults(
  events: readonly HolderEvent[],
  price: number,
  leader: string,
  skip: readonly string[] = [],
): HolderResult[] {
  const byHolder = new Map<string, { shares: number; putIn: number; takenOut: number; since: number }>();
  const get = (account: string) => {
    const key = account.toLowerCase();
    let row = byHolder.get(key);
    if (!row) byHolder.set(key, (row = { shares: 0, putIn: 0, takenOut: 0, since: 0 }));
    return row;
  };
  for (const event of [...events].sort((a, b) => a.time - b.time)) {
    if (event.kind === 'shares') {
      if (!/^0x0+$/.test(event.from)) get(event.from).shares -= event.shares;
      if (!/^0x0+$/.test(event.to)) get(event.to).shares += event.shares;
    } else if (event.kind === 'in') {
      const row = get(event.account);
      row.putIn += event.usd;
      if (!row.since) row.since = event.time;
    } else {
      get(event.account).takenOut += event.usd;
    }
  }
  const excluded = new Set([leader, ...skip].map((a) => a.toLowerCase()));
  return [...byHolder]
    .filter(([account, row]) => !excluded.has(account) && row.putIn > 0 && row.shares > 1e-9)
    .map(([account, row]) => {
      const value = row.shares * price;
      const earned = value + row.takenOut - row.putIn;
      return {
        account: account as Address,
        shares: row.shares,
        value,
        putIn: row.putIn,
        takenOut: row.takenOut,
        since: row.since,
        earned,
        result: earned / row.putIn,
      };
    })
    .sort((a, b) => b.value - a.value);
}

/** Share of holders in profit and their median result; null without depositors. */
export function depositorFigures(results: readonly HolderResult[]): { inProfit: number | null; median: number | null } {
  if (!results.length) return { inProfit: null, median: null };
  const sorted = results.map((r) => r.result).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    inProfit: results.filter((r) => r.earned > 0).length / results.length,
    median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
  };
}

/** Return, drawdown and age figures of a share-price history at `now` (unix seconds). */
export function pathStats(points: readonly HistoryPoint[], now: number) {
  const first = points[0];
  const last = points.at(-1);
  return {
    month: points.length >= 2 ? returnOver([...points], 30 * DAY) : null,
    sinceLaunch: first && last && first.sharePrice > 0 ? last.sharePrice / first.sharePrice - 1 : null,
    maxDrawdown: points.length >= 2 ? maxDrawdown([...points]) : null,
    createdAt: first?.time ?? null,
    ageDays: first ? Math.max(0, Math.floor((now - first.time) / DAY)) : null,
  };
}

/** Net USD in over the last day from the vault's deposits and withdrawals. */
export function dayFlow(activity: readonly { kind: string; time: number; amount: bigint }[], now: number): number {
  let flow = 0;
  for (const item of activity) {
    if (item.time < now - DAY) continue;
    if (item.kind === 'deposit') flow += usdcToNumber(item.amount);
    if (item.kind === 'withdrawal') flow -= usdcToNumber(item.amount);
  }
  return flow;
}

/** USD deposited across vaults within the last `seconds`. */
export function depositsWithin(
  activities: readonly (readonly { kind: string; time: number; amount: bigint }[])[],
  now: number,
  seconds: number,
): number {
  let total = 0;
  for (const activity of activities) {
    for (const item of activity) {
      if (item.kind === 'deposit' && item.time >= now - seconds) total += usdcToNumber(item.amount);
    }
  }
  return total;
}

/**
 * The value of a wallet's holdings through the last `days`, from each vault's share-price history: what the holding
 * is worth now, scaled by the price then over the price now (the holdings as they are today, not past deposits).
 */
export function portfolioSeries(
  holdings: readonly { usd: number; history: readonly { time: number; value: number }[] }[],
  now: number,
  days = 30,
  samples = 30,
): number[] {
  if (!holdings.length) return [];
  const priceAt = (history: readonly { time: number; value: number }[], time: number) => {
    let found = history[0]?.value ?? 0;
    for (const point of history) {
      if (point.time > time) break;
      found = point.value;
    }
    return found;
  };
  return Array.from({ length: samples }, (_, i) => {
    const time = now - ((samples - 1 - i) * days * DAY) / (samples - 1);
    return holdings.reduce((sum, h) => {
      const last = h.history.at(-1)?.value ?? 0;
      return sum + (last > 0 && h.history.length ? (h.usd * priceAt(h.history, time)) / last : h.usd);
    }, 0);
  });
}
