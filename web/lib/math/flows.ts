import { DAY, HOUR, MONTH, WEEK } from './thresholds.ts';

/**
 * Deposits and withdrawals through a vault, summed over trailing windows or UTC days. The leader's seed is a `seed`
 * row: it is the leader's stake, not a depositor flow, and is left out unless asked (`includeSeed`), the one rule
 * for the indexer, the cards, the sidebar and the studio (D5).
 */
export type FlowRow = { time: number; usd: number; kind: 'in' | 'out' | 'seed' };

export type FlowWindow = { inUsd: number; outUsd: number; netUsd: number; deposits: number; withdrawals: number };

export type FlowWindows = {
  hour: FlowWindow;
  day: FlowWindow;
  week: FlowWindow;
  month: FlowWindow;
  all: FlowWindow;
  lastAt: number | null;
};

export type FlowOptions = { includeSeed?: boolean };

const emptyWindow = (): FlowWindow => ({ inUsd: 0, outUsd: 0, netUsd: 0, deposits: 0, withdrawals: 0 });

function add(w: FlowWindow, usd: number, kind: 'in' | 'out') {
  if (kind === 'in') {
    w.inUsd += usd;
    w.deposits++;
  } else {
    w.outUsd += usd;
    w.withdrawals++;
  }
  w.netUsd = w.inUsd - w.outUsd;
}

const kept = (r: FlowRow, opts: FlowOptions): 'in' | 'out' | null =>
  r.kind === 'seed' ? (opts.includeSeed ? 'in' : null) : r.kind;

/** Trailing windows ending at `now` (unix seconds): the last hour, day, week, 30 days and the whole record. */
export function flowWindows(rows: readonly FlowRow[], now: number, opts: FlowOptions = {}): FlowWindows {
  const out: FlowWindows = {
    hour: emptyWindow(),
    day: emptyWindow(),
    week: emptyWindow(),
    month: emptyWindow(),
    all: emptyWindow(),
    lastAt: null,
  };
  for (const r of rows) {
    const kind = kept(r, opts);
    if (!kind) continue;
    const usd = Math.abs(r.usd);
    out.lastAt = Math.max(out.lastAt ?? 0, r.time);
    add(out.all, usd, kind);
    if (r.time >= now - HOUR) add(out.hour, usd, kind);
    if (r.time >= now - DAY) add(out.day, usd, kind);
    if (r.time >= now - WEEK) add(out.week, usd, kind);
    if (r.time >= now - MONTH) add(out.month, usd, kind);
  }
  return out;
}

/** Net USD in over the trailing 24 hours. */
export const dayFlow = (rows: readonly FlowRow[], now: number, opts: FlowOptions = {}): number =>
  flowWindows(rows, now, opts).day.netUsd;

/** Deposits and withdrawals per UTC day over the last `days`, oldest first; the last bucket is today. */
export function dailyBuckets(
  rows: readonly FlowRow[],
  now: number,
  days: number,
  opts: FlowOptions = {},
): { start: number; in: number; out: number }[] {
  const today = Math.floor(now / DAY) * DAY;
  const first = today - (days - 1) * DAY;
  const buckets = Array.from({ length: days }, (_, i) => ({ start: first + i * DAY, in: 0, out: 0 }));
  for (const r of rows) {
    const kind = kept(r, opts);
    if (!kind) continue;
    const i = Math.floor((r.time - first) / DAY);
    if (i < 0 || i >= days) continue;
    buckets[i][kind] += Math.abs(r.usd);
  }
  return buckets;
}
