import type { HistoryPoint } from './metrics';

/** One period of Hyperliquid's `portfolio` / `vaultDetails.portfolio`: [ms, value] pairs as strings. */
export type PortfolioPeriod = {
  accountValueHistory: [number, string][];
  /** PnL since the start of the period: trading only, deposits and withdrawals excluded. */
  pnlHistory: [number, string][];
};

type Sample = { time: number; nav: number; earned: number };

function interpolate(samples: Sample[], time: number): number {
  let before = samples[0];
  for (const sample of samples) {
    if (sample.time > time) {
      const span = sample.time - before.time;
      return span > 0 ? before.earned + ((sample.earned - before.earned) * (time - before.time)) / span : before.earned;
    }
    before = sample;
  }
  return before.earned;
}

/**
 * Stitches Hyperliquid's all-time, month and week series (each coarser further back) into one history, and turns
 * PnL into a share-price-like index: each step's return is its PnL over the account value before it, so deposits and
 * withdrawals do not move the index (a time-weighted return, what a share price measures in our vaults).
 */
export function historyFromPortfolio(
  periods: Partial<Record<'allTime' | 'month' | 'week', PortfolioPeriod>>,
): HistoryPoint[] {
  let samples: Sample[] = [];
  for (const name of ['allTime', 'month', 'week'] as const) {
    const period = periods[name];
    if (!period || period.pnlHistory.length === 0) continue;
    const navs = new Map(period.accountValueHistory.map(([ms, value]) => [ms, Number(value)]));
    const finer = period.pnlHistory.map(([ms, pnl]) => ({
      time: Math.floor(ms / 1000),
      nav: navs.get(ms) ?? 0,
      earned: Number(pnl),
    }));
    if (samples.length === 0) {
      samples = finer;
      continue;
    }
    // The finer period's PnL starts at 0: lift it to what the coarser history had earned by then.
    const start = finer[0].time;
    const base = interpolate(samples, start);
    samples = [...samples.filter((s) => s.time < start), ...finer.map((s) => ({ ...s, earned: base + s.earned }))];
  }

  let index = 1;
  return samples.map((sample, i) => {
    const previous = samples[i - 1];
    if (previous && previous.nav > 0) index *= 1 + (sample.earned - previous.earned) / previous.nav;
    return { time: sample.time, nav: sample.nav, earned: sample.earned, sharePrice: index };
  });
}
