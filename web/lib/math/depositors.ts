import type { HistoryPoint } from './series.ts';
import { HOLDING_MIN_SHARES } from './thresholds.ts';

/**
 * What a depositor made, for every kind of vault and both packages. The definitions:
 *  - put in: USDC deposited, gross; taken out: USDC received back (withdrawals, close-cost refunds, distributions);
 *  - value: the shares' worth now (ours) or the equity Hyperliquid reports;
 *  - result (USD) = value + takenOut − putIn; result over put-in = result / putIn (B6: never over the net flow);
 *  - the leader's seed is not a deposit in the vault's flows (it is the leader's stake), but it is "put in" on the
 *    leader's own row.
 */

/** A movement of one holder's position: shares moved (as a number of shares) or USDC put in / taken out. */
export type HolderEvent =
  | { time: number; kind: 'shares'; from: string; to: string; shares: number }
  | { time: number; kind: 'in' | 'out'; account: string; usd: number };

/** One holder at the end of the history. */
export type HolderResult = {
  account: string;
  shares: number;
  value: number;
  putIn: number;
  takenOut: number;
  /** First deposit, unix seconds (0 when never deposited). */
  since: number;
  /** value + takenOut − putIn. */
  earned: number;
  /** earned over putIn (0 when nothing was put in). */
  result: number;
};

/** The result figures of one position. */
export function resultOf(value: number, putIn: number, takenOut: number): { earned: number; pct: number | null } {
  const earned = value + takenOut - putIn;
  return { earned, pct: putIn > 0 ? earned / putIn : null };
}

const isZero = (address: string) => /^0x0+$/.test(address);

/**
 * Every holder's result at `price`, from the vault's share moves and USDC in and out. Holders who never put USDC in
 * (fee shares minted to the leader and the platform) and the leader are left out: they are not depositors. The
 * depositor lists ask for more: `include.left` keeps depositors who took everything out (zero shares and value: the
 * record of who ever came), `include.unpaid` keeps holders who never put USDC in but hold shares (the platform's fee
 * shares), and an empty `leader` keeps the leader's own row.
 */
export function holderResults(
  events: readonly HolderEvent[],
  price: number,
  leader: string,
  skip: readonly string[] = [],
  include: { left?: boolean; unpaid?: boolean } = {},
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
      if (!isZero(event.from)) get(event.from).shares -= event.shares;
      if (!isZero(event.to)) get(event.to).shares += event.shares;
    } else if (event.kind === 'in') {
      const row = get(event.account);
      row.putIn += event.usd;
      if (!row.since) row.since = event.time;
    } else {
      get(event.account).takenOut += event.usd;
    }
  }
  const excluded = new Set([leader, ...skip].filter(Boolean).map((a) => a.toLowerCase()));
  const holding = (shares: number) => shares > HOLDING_MIN_SHARES;
  return [...byHolder]
    .filter(
      ([account, row]) =>
        !excluded.has(account) &&
        (row.putIn > 0 ? include.left || holding(row.shares) : Boolean(include.unpaid) && holding(row.shares)),
    )
    .map(([account, row]) => {
      const value = holding(row.shares) ? row.shares * price : 0;
      const { earned, pct } = resultOf(value, row.putIn, row.takenOut);
      return {
        account,
        shares: row.shares,
        value,
        putIn: row.putIn,
        takenOut: row.takenOut,
        since: row.since,
        earned,
        result: pct ?? 0,
      };
    })
    .sort((a, b) => b.value - a.value);
}

/** The median of a list of numbers (the mean of the middle two for an even count); null for none. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Share of holders in profit (result above zero) and their median result over put-in; null without holders. `pct`
 * null on a row (put-in unknown) keeps the row out of the median, not out of the in-profit share.
 */
export function depositorFigures(results: readonly { earned: number; result: number | null }[]): {
  inProfit: number | null;
  median: number | null;
} {
  if (!results.length) return { inProfit: null, median: null };
  return {
    inProfit: results.filter((r) => r.earned > 0).length / results.length,
    median: median(results.map((r) => r.result).filter((r): r is number => r !== null)),
  };
}

/**
 * What one holder has made in the vault at each sample: the value of their shares then, minus what they had put in
 * net of what they had taken out. Fee shares the leader is minted count as earnings (nothing was paid for them).
 * Returned in the HistoryPoint shape with `earned` holding that figure, so the chart can draw it like the vault's.
 */
export function holderEarnings(
  points: readonly HistoryPoint[],
  events: readonly HolderEvent[],
  holder: string,
): HistoryPoint[] {
  const me = holder.toLowerCase();
  const sorted = [...events].sort((a, b) => a.time - b.time);
  let shares = 0;
  let contributed = 0;
  let next = 0;
  let involved = false;
  const out: HistoryPoint[] = [];
  for (const point of points) {
    for (; next < sorted.length && sorted[next].time <= point.time; next++) {
      const event = sorted[next];
      if (event.kind === 'shares') {
        if (event.to.toLowerCase() === me) shares += event.shares;
        if (event.from.toLowerCase() === me) shares -= event.shares;
        if (event.to.toLowerCase() === me || event.from.toLowerCase() === me) involved = true;
      } else if (event.account.toLowerCase() === me) {
        contributed += event.kind === 'in' ? event.usd : -event.usd;
        involved = true;
      }
    }
    out.push({ ...point, earned: involved ? shares * point.sharePrice - contributed : 0 });
  }
  return involved ? out : [];
}
