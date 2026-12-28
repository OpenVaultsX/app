import type { HistoryPoint } from './series.ts';

/**
 * Cumulative PnL from share prices and supplies, an estimate for a vault without a `portfolio` to read (the devnet):
 * between two samples the holders made (price change × shares held through the whole interval, the smaller of the
 * two supplies). Deposits and withdrawals move NAV but not the price, so they do not count as earnings; and a price
 * move seen only by the few shares left after a large exit is not multiplied by the shares that left.
 */
export function cumulativeEarned(
  samples: readonly { time: number; sharePrice: number; supply: number; nav: number }[],
): HistoryPoint[] {
  let earned = 0;
  return samples.map((sample, i) => {
    if (i > 0) {
      const held = Math.min(samples[i - 1].supply, sample.supply);
      earned += (sample.sharePrice - samples[i - 1].sharePrice) * held;
    }
    return { time: sample.time, sharePrice: sample.sharePrice, nav: sample.nav, earned };
  });
}

/** USD earned over the last `seconds` of a sampled history (last minus the first point inside the window). */
export function earnedOver(points: readonly { time: number; earned: number }[], seconds: number): number | null {
  const last = points.at(-1);
  if (!last) return null;
  const first = points.find((p) => p.time >= last.time - seconds) ?? points[0];
  return last.earned - first.earned;
}
