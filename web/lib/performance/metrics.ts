/** One sample of a vault's history: share price in USDC per share, NAV in USDC, and the PnL earned so far. */
export type HistoryPoint = {
  /** Unix seconds. */
  time: number;
  sharePrice: number;
  nav: number;
  /** USDC the vault made for its holders since creation: deposits and withdrawals excluded. */
  earned: number;
};

const YEAR = 365 * 86_400;

/** The last point at or before `time`, or the first point if all are later. */
function pointAt(points: HistoryPoint[], time: number): HistoryPoint {
  let found = points[0];
  for (const point of points) {
    if (point.time > time) break;
    found = point;
  }
  return found;
}

/** Share price change over the last `seconds` (or since the first point), as a fraction. */
export function returnOver(points: HistoryPoint[], seconds: number): number | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const start = pointAt(points, last.time - seconds);
  return start.sharePrice > 0 ? last.sharePrice / start.sharePrice - 1 : null;
}

/**
 * Annualised return over the last 30 days, or over the vault's whole life if it is younger, without compounding
 * (the way Hyperliquid shows vault APR). Null until there is a day of history.
 */
export function apr(points: HistoryPoint[]): number | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const start = pointAt(points, last.time - 30 * 86_400);
  const span = last.time - start.time;
  if (span < 86_400 || start.sharePrice <= 0) return null;
  return (last.sharePrice / start.sharePrice - 1) * (YEAR / span);
}

/** Largest peak-to-trough fall of the share price, as a positive fraction. */
export function maxDrawdown(points: HistoryPoint[]): number {
  let peak = 0;
  let worst = 0;
  for (const { sharePrice } of points) {
    peak = Math.max(peak, sharePrice);
    if (peak > 0) worst = Math.max(worst, 1 - sharePrice / peak);
  }
  return worst;
}

/**
 * Cumulative PnL from share prices and supplies: between two samples the holders made (price change × shares held
 * through the whole interval, the smaller of the two supplies). Deposits and withdrawals move NAV but not the price,
 * so they do not count as earnings; and a price move seen only by the few shares left after a large exit is not
 * multiplied by the shares that left.
 */
export function cumulativeEarned(samples: { time: number; sharePrice: number; supply: number; nav: number }[]) {
  let earned = 0;
  return samples.map((sample, i) => {
    if (i > 0) {
      const held = Math.min(samples[i - 1].supply, sample.supply);
      earned += (sample.sharePrice - samples[i - 1].sharePrice) * held;
    }
    return { time: sample.time, sharePrice: sample.sharePrice, nav: sample.nav, earned };
  });
}

/** Points no older than `seconds` before the last one; everything for `null`. */
export function windowed<P extends { time: number }>(points: readonly P[], seconds: number | null): P[] {
  if (seconds === null || points.length === 0) return points.slice();
  const from = points[points.length - 1].time - seconds;
  const inside = points.filter((point) => point.time >= from);
  // Start the window from the value it had at its left edge, so a quiet period still draws a line.
  const before = points.filter((point) => point.time < from).at(-1);
  return before ? [{ ...before, time: from }, ...inside] : inside;
}
