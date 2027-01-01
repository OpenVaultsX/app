import { pointAt, type Point } from './series.ts';
import { DAY, MONTH, YEAR } from './thresholds.ts';

/**
 * The one return over a window, for every kind of vault and both packages. The line it reads is time-weighted
 * already (our vaults: the exact share price; Hyperliquid's: the PnL index of `portfolio.ts`), so the change of the
 * line over the window is the return a depositor who held through it made, whatever money came or went.
 *
 * Rules (owner decisions):
 *  - the window ends at the record's last point (`anchor: 'last'`), or at a given time;
 *  - the window starts at the last point at or before `anchor − windowS`;
 *  - a record shorter than the window lies wholly inside it, so the window's return is the whole record's (a vault
 *    five days old made over the last 30 days what it made since launch). Rankings still ask a month of record
 *    (`hasRecord`). `windowS: null` is the whole record.
 */
export type ReturnOptions = {
  /** Seconds; null for the whole record. */
  windowS: number | null;
  /** The window's end: the last point (default) or a unix time. */
  anchor?: 'last' | number;
};

export function returnOver(points: readonly Point[], opts: ReturnOptions): number | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  if (opts.windowS === null) return ratio(points[0], last);
  const end = opts.anchor === undefined || opts.anchor === 'last' ? last.time : opts.anchor;
  const from = end - opts.windowS;
  // A record younger than the window lies inside it: its return over the window is the whole record's.
  if (points[0].time > from) return ratio(points[0], last);
  const start = pointAt(points, from);
  return start ? ratio(start, last) : null;
}

/** Last over first less one; null from a start at or below zero. */
const ratio = (start: Point, last: Point): number | null => (start.value > 0 ? last.value / start.value - 1 : null);

/** Change over the whole record. */
export const sinceStart = (points: readonly Point[]): number | null => returnOver(points, { windowS: null });

/** A return over `spanS` seconds scaled to a year without compounding (the way Hyperliquid shows vault APR). */
export const annualise = (ret: number, spanS: number): number | null => (spanS > 0 ? ret * (YEAR / spanS) : null);

/**
 * Annualised return over the last 30 days, or over the record where it is shorter than that but at least a day,
 * without compounding. Null under a day of record.
 */
export function apr(points: readonly Point[]): number | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const start = pointAt(points, last.time - MONTH) ?? points[0];
  const span = last.time - start.time;
  if (span < DAY || start.value <= 0) return null;
  return annualise(last.value / start.value - 1, span);
}
