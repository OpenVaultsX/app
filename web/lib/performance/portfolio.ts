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
 * One step's return: its PnL over the capital that was in the vault during the step. The samples (a week apart in the
 * all-time series) do not say when within the step money came in or went out, so the base is the larger of the account
 * value before the step and the one after it less the PnL (before plus net deposits). Dividing by the value before
 * alone breaks when a deposit lands mid-step and the larger account then loses more than the starting value: the step
 * falls below −100% and the index turns negative. With this base a step can lose at most everything.
 */
export function stepReturn(navBefore: number, navAfter: number, pnl: number): number | null {
  const base = Math.max(navBefore, navAfter - pnl);
  return base > 0 ? pnl / base : null;
}

/**
 * Stitches Hyperliquid's all-time, month and week series (each coarser further back) into one history, and turns
 * PnL into a share-price-like index from `stepReturn`, so deposits and withdrawals do not move the index (a
 * time-weighted return, what a share price measures in our vaults). It stays above zero.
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
    const step = previous ? stepReturn(previous.nav, sample.nav, sample.earned - previous.earned) : null;
    if (step !== null) index *= 1 + step;
    return { time: sample.time, nav: sample.nav, earned: sample.earned, sharePrice: index };
  });
}
