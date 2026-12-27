import type { Address } from 'viem';

import { maxDrawdown, returnOver, type HistoryPoint } from '@/lib/performance/metrics';
import type { HolderEvent } from '@/lib/performance/mine';
import { usdcToNumber } from '@/lib/utils/format';

/**
 * Every vault statistic the app shows (Discover, the sidebar, the vault page, the portfolio, compare) has this one
 * shape, whichever source the vault comes from. Each source has one adapter that fills it (lib/vaults/adapters/ours.ts
 * from on-chain reads and the vault's event log, lib/vaults/adapters/hyperliquid.ts from Hyperliquid's stats file and
 * vaultDetails), and each field below states what it means and where each source takes it from. A figure a source
 * cannot give is null, never another number in its place, and `gaps` says why, so the page can show the reason next
 * to "—". Fractions are 0.05 for 5%; USD as numbers.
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

/** Why a figure is null. 'loading': asked for, not answered yet; 'unavailable': the source did not answer;
 *  'noRecord': too little history to measure; the rest are limits of Hyperliquid's API (see `gapHint`). */
export type GapReason = 'loading' | 'unavailable' | 'noRecord' | 'hlNoShares' | 'hlNotGiven' | 'hlCapped';

/** The figures that can carry a gap reason. */
export type GapField =
  | 'sharePrice'
  | 'day'
  | 'week'
  | 'month'
  | 'sinceLaunch'
  | 'maxDrawdown'
  | 'monthDrawdown'
  | 'ageDays'
  | 'leaderStake'
  | 'depositors'
  | 'inProfit'
  | 'medianResult'
  | 'feeBps'
  | 'lockupSeconds'
  | 'flowDay'
  | 'history';

export type VaultStats = {
  address: Address;
  name: string;
  leader: Address;
  mode: VaultMode;
  stopped: boolean;
  /** A deposit would be refused now. Ours: the contract (stopped, or the leader at their minimum share).
   *  Hyperliquid: vaultDetails `allowDeposits` is false (false until vaultDetails answers). */
  depositsClosed: boolean;
  /** USD. Ours: `netAssets`. Hyperliquid: the stats file's `summary.tvl` (vaultDetails' latest account value on the
   *  vault page when the stats file has not loaded). */
  tvl: number;
  /** USDC per share. Hyperliquid: null ('hlNoShares'), its vaults keep equity per depositor. */
  sharePrice: number | null;
  /** Returns over the last 24 hours and 7 days: `returnOverWindow` on `history`, the same PnL-index definition as
   *  `month` and `sinceLaunch`, for every kind of vault. Optional only for drafts (the create form's preview). */
  day?: number | null;
  week?: number | null;
  /** 30-day return: `returnOverWindow(history, 30 days)`. Ours: the PnL index of the vault's Hyperliquid account
   *  (share-price samples on the devnet). Hyperliquid: the PnL index from vaultDetails, not its `apr` × 30 / 365. */
  month: number | null;
  /** Change since the first record. Ours: share price. Hyperliquid: the PnL index (`history`) from vaultDetails. */
  sinceLaunch: number | null;
  /** Largest fall from a peak over the whole record, positive. Ours: share price. Hyperliquid: the PnL index from
   *  vaultDetails (weekly samples before the last month, so it can miss a fall inside a week). */
  maxDrawdown: number | null;
  /** Largest fall from a peak over the last 30 days of `history` (what Discover ranks on). Optional only for drafts
   *  (the create form's preview); both adapters fill it. */
  monthDrawdown?: number | null;
  /** Unix seconds of creation, and whole days since. Ours: the first history point. Hyperliquid: the stats file's
   *  `createTimeMillis` (null on the vault page until the stats file loads). */
  createdAt: number | null;
  ageDays: number | null;
  /** The leader's own part of the vault (0..1) and its USD value. Hyperliquid: vaultDetails `leaderFraction`. */
  leaderStake: number | null;
  leaderStakeUsd: number | null;
  /** People with money in, the leader not counted. Hyperliquid: vaultDetails `followers` with equity above zero,
   *  less its "Leader" entry; the list stops at 100 entries, so then `depositorsCapped`: "this many or more". */
  depositors: number | null;
  depositorsCapped?: boolean;
  /** Share of those depositors whose all-time result is positive. Hyperliquid: followers' `allTimePnl` > 0, only when
   *  the list is complete ('hlCapped' otherwise: the 100 listed are the largest, not a fair sample). */
  inProfit?: number | null;
  /** Median depositor result (fraction of what they put in). Hyperliquid: null ('hlNotGiven'), it does not give
   *  what each follower put in. */
  medianResult?: number | null;
  /** Performance fee in bps. Hyperliquid: vaultDetails `leaderCommission` (HLP: 0). */
  feeBps: number | null;
  /** Lock-up after each deposit, seconds. Hyperliquid: 4 days for HLP, 1 day for leaders' vaults (knowledge V1). */
  lockupSeconds: number | null;
  /** Markets listed at creation (labels); null when the vault does not list them (API and Hyperliquid vaults). */
  markets: string[] | null;
  /** Public vaults: most perp notional of all positions together, in bps of the NAV (≥ 500_000: no cap). */
  exposureCapBps: number | null;
  /** Ours: share price through time. Hyperliquid: the PnL index from vaultDetails (historyFromPortfolio), the same
   *  line the vault page charts. Oldest first. */
  history: { time: number; value: number }[];
  /** Net USD in (deposits − withdrawals) over the last 24 hours. Hyperliquid: null ('hlNotGiven'). */
  flowDay: number | null;
  /** USD the connected wallet has in it. */
  mine?: number;
  /** The leader's showcase text; null when they wrote none (or for Hyperliquid vaults). */
  profile?: LeaderProfile | null;
  /** A mainnet test-case vault (lib/config/testCases.ts): listed under Test cases, not in Discover. */
  testCase?: boolean;
  /** Why a null figure above is null. */
  gaps?: Partial<Record<GapField, GapReason>>;
};

/** The reason `field` is null, when the adapter gave one and the figure really is missing. */
export function gapOf(vault: Pick<VaultStats, 'gaps'> & Partial<VaultStats>, field: GapField): GapReason | undefined {
  const value = vault[field];
  const missing = value === null || value === undefined || (Array.isArray(value) && value.length < 2);
  return missing ? vault.gaps?.[field] : undefined;
}

/**
 * Change of a history over its last `seconds` (the whole record for null): the last point against the last point at or
 * before the window's start, or the first point when the record is younger than the window. The one definition of a
 * return over a period for every kind of vault, whatever series the adapter built (the PnL index of the vault's
 * Hyperliquid account, share-price samples on the devnet). Null under two points or from a start at or below zero.
 */
export function returnOverWindow(
  history: readonly { time: number; value: number }[],
  seconds: number | null,
): number | null {
  if (history.length < 2) return null;
  const last = history[history.length - 1];
  let start = history[0];
  if (seconds !== null) {
    const from = last.time - seconds;
    for (const point of history) {
      if (point.time > from) break;
      start = point;
    }
  }
  return start.value > 0 ? last.value / start.value - 1 : null;
}

/** Largest fall from a peak over the last `seconds` of a history (the window ends at its last point). */
export function windowDrawdown(history: readonly { time: number; value: number }[], seconds: number): number | null {
  const end = history.at(-1)?.time;
  if (end === undefined || history.length < 2) return null;
  let peak = 0;
  let worst = 0;
  for (const p of history) {
    if (p.time < end - seconds || p.value <= 0) continue;
    peak = Math.max(peak, p.value);
    worst = Math.max(worst, 1 - p.value / peak);
  }
  return worst;
}

/** The leader as cards show them: the profile's name, else the short address. */
export function leaderLabel(vault: Pick<VaultStats, 'leader' | 'profile'>, short: (address: string) => string): string {
  const name = vault.profile?.name.trim();
  return name ? name : short(vault.leader);
}

/** Seconds in a day and in a week. */
export const DAY = 86_400;
export const WEEK = 7 * DAY;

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
