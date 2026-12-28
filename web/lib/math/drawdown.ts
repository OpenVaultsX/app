import type { Point } from './series.ts';

/**
 * Falls from a peak, on the same time-weighted line `returns.ts` reads (the share price or the PnL index). Positive
 * fractions: 0.12 means the line fell 12 % from its highest point. Points at or below zero are skipped (an empty
 * record pads with zeros).
 */

/** The deepest fall from a peak over the whole line; null under two points. */
export function maxDrawdown(points: readonly Point[]): number | null {
  if (points.length < 2) return null;
  return worstFall(points);
}

/** The deepest fall from a peak over the last `seconds` of the line, the window ending at its last point (or at
 *  `anchor`). Null under two points. */
export function windowDrawdown(
  points: readonly Point[],
  seconds: number,
  anchor: 'last' | number = 'last',
): number | null {
  if (points.length < 2) return null;
  const end = anchor === 'last' ? points[points.length - 1].time : anchor;
  return worstFall(points.filter((p) => p.time >= end - seconds && p.time <= end));
}

/** Each point's fall from the peak so far (0 at a new high), for a drawdown band under a chart. */
export function drawdownPath(points: readonly Point[]): Point[] {
  let peak = 0;
  return points.map((p) => {
    if (p.value > peak) peak = p.value;
    return { time: p.time, value: peak > 0 && p.value > 0 ? 1 - p.value / peak : 0 };
  });
}

function worstFall(points: readonly Point[]): number {
  let peak = 0;
  let worst = 0;
  for (const { value } of points) {
    if (value <= 0) continue;
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.max(worst, 1 - value / peak);
  }
  return worst;
}
