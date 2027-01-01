import { SERIES_MAX_POINTS } from './thresholds.ts';

/** One point of a line: unix seconds and a value (a share price, a PnL index, USD). Oldest first everywhere. */
export type Point = { time: number; value: number };

/** One sample of a vault's history as the chain gives it: share price, NAV and the PnL earned so far. */
export type HistoryPoint = {
  /** Unix seconds. */
  time: number;
  sharePrice: number;
  nav: number;
  /** USDC the vault made for its holders since creation: deposits and withdrawals excluded. */
  earned: number;
};

/** The share-price line of a sampled history. */
export const toPoints = (points: readonly HistoryPoint[]): Point[] =>
  points.map((p) => ({ time: p.time, value: p.sharePrice }));

/** The last point at or before `time`; null when every point is later. */
export function pointAt<P extends { time: number }>(points: readonly P[], time: number): P | null {
  let found: P | null = null;
  for (const point of points) {
    if (point.time > time) break;
    found = point;
  }
  return found;
}

/** The value in force at `time`: the last point at or before it, else the first point's value, else `fallback`. */
export function valueAt(points: readonly Point[], time: number, fallback = 0): number {
  return pointAt(points, time)?.value ?? points[0]?.value ?? fallback;
}

/**
 * Points no older than `seconds` before the last one; everything for `null`. The window starts from the value the
 * line had at its left edge, so a quiet period still draws a line and a change over the window is the period's.
 */
export function windowed<P extends { time: number }>(points: readonly P[], seconds: number | null): P[] {
  if (seconds === null || points.length === 0) return points.slice();
  return windowFrom(points, points[points.length - 1].time - seconds);
}

/**
 * Points from `from` on, the value in force at `from` carried in as a point there when the line is older and has no
 * point at `from` itself. A record that starts after `from` is returned whole from its first point: the line is never
 * padded back to `from`.
 */
export function windowFrom<P extends { time: number }>(points: readonly P[], from: number): P[] {
  const inside = points.filter((point) => point.time >= from);
  const before = points.filter((point) => point.time < from).at(-1);
  return before && inside[0]?.time !== from ? [{ ...before, time: from }, ...inside] : inside;
}

/** At most `max` points, evenly picked, the last one always kept (a sparkline). */
export function thin<T>(points: readonly T[], max = SERIES_MAX_POINTS): T[] {
  if (points.length <= max) return points.slice();
  const step = points.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)]);
  out.push(points[points.length - 1]);
  return out;
}

/** The last point of each `bucket`-second bucket, at the bucket's start. */
export function bucketed(points: readonly Point[], bucket: number): Point[] {
  const last = new Map<number, number>();
  for (const p of points) last.set(Math.floor(p.time / bucket) * bucket, p.value);
  return [...last.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }));
}
