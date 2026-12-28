import { valueAt, type Point } from './series.ts';
import { DAY } from './thresholds.ts';

/**
 * A wallet's holdings through time, from each vault's time-weighted line (share price or PnL index): what the holding
 * is worth now, scaled by the line then over the line now (the holdings as they are today, not past deposits).
 */
export type Holding = { usd: number; history: readonly Point[] };

/** The holdings' value at `time`. */
export function holdingsValueAt(holdings: readonly Holding[], time: number): number {
  return holdings.reduce((sum, h) => {
    const last = h.history.at(-1)?.value ?? 0;
    return sum + (last > 0 && h.history.length ? (h.usd * valueAt(h.history, time)) / last : h.usd);
  }, 0);
}

/** `samples` values over the last `days`, the last one at `now`. */
export function holdingsSeries(holdings: readonly Holding[], now: number, days = 30, samples = 30): number[] {
  if (!holdings.length) return [];
  return Array.from({ length: samples }, (_, i) =>
    holdingsValueAt(holdings, now - ((samples - 1 - i) * days * DAY) / (samples - 1)),
  );
}

/** Today's change of the holdings' value: now against exactly 24 hours ago. */
export function holdingsDayChange(holdings: readonly Holding[], now: number): number {
  return holdingsValueAt(holdings, now) - holdingsValueAt(holdings, now - DAY);
}
