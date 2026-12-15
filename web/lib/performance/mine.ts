import type { HistoryPoint } from './metrics';

/** A movement of one holder's position: shares moved (18 dec as a number of shares) or USDC put in / taken out. */
export type HolderEvent =
  | { time: number; kind: 'shares'; from: string; to: string; shares: number }
  | { time: number; kind: 'in' | 'out'; account: string; usd: number };

/**
 * What one holder has made in the vault at each sample: the value of their shares then, minus what they had put in
 * net of what they had taken out. Fee shares the leader is minted count as earnings (nothing was paid for them).
 * Returned in the HistoryPoint shape with `earned` holding that figure, so the chart can draw it like the vault's.
 */
export function holderEarnings(points: HistoryPoint[], events: HolderEvent[], holder: string): HistoryPoint[] {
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
