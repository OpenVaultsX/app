import type { HistoryPoint, Point } from './series.ts';
import type { Period } from './thresholds.ts';

/**
 * Hyperliquid's `portfolio` / `vaultDetails.portfolio` answer: the windows it carries, the PnL index built from it
 * (the time-weighted line every return and drawdown of a HyperCore account is measured on, D1), and the USD lines a
 * chart draws. One implementation for the site and the indexer.
 */

/** One period of a `portfolio` answer: [ms, value] pairs as strings. */
export type PortfolioPeriod = {
  accountValueHistory: [number, string][];
  /** PnL since the start of the period: trading only, deposits and withdrawals excluded. */
  pnlHistory: [number, string][];
  /** Traded volume in the period, USD (absent in older answers and trimmed fixtures). */
  vlm?: string;
};

/** The raw answer as the API gives it. */
export type PortfolioRaw = readonly (readonly [string, PortfolioPeriod])[];

/** The four chart periods by their Hyperliquid names. */
export type PortfolioWindows = Partial<Record<'day' | 'week' | 'month' | 'allTime', PortfolioPeriod>>;
/** Which family of windows a series came from: `perp*` (perp account only) or the plain ones (spot included). */
export type PortfolioScope = 'perp' | 'all';

const PERP_NAMES = { day: 'perpDay', week: 'perpWeek', month: 'perpMonth', allTime: 'perpAllTime' } as const;
const PERIOD_KEYS: Record<Period, keyof PortfolioWindows> = {
  day: 'day',
  week: 'week',
  month: 'month',
  all: 'allTime',
};

/**
 * The windows a vault's charts and returns use. The `perp*` windows are preferred: the plain ones add spot balances
 * at USD value, so on our vaults they move with the HYPE kept for gas, which the share price does not count (live
 * 2026-12-27, knowledge V15). Hyperliquid's own vaults trade perps only (V3), so for them both families are equal.
 * Answers without `perp*` windows (older vaultDetails reads) fall back to the plain ones, per window.
 */
export function portfolioWindows(raw: PortfolioRaw): { windows: PortfolioWindows; scope: PortfolioScope } {
  // Answers trimmed or stored without one of the arrays (older fixtures) are read as empty, never as a crash.
  const byName = new Map(
    raw.map(([name, period]) => [
      name,
      { ...period, accountValueHistory: period?.accountValueHistory ?? [], pnlHistory: period?.pnlHistory ?? [] },
    ]),
  );
  const hasPerp = Object.values(PERP_NAMES).some((name) => byName.has(name));
  const windows: PortfolioWindows = {};
  for (const [plain, perp] of Object.entries(PERP_NAMES) as [keyof PortfolioWindows, string][]) {
    const found = (hasPerp ? byName.get(perp) : undefined) ?? byName.get(plain);
    if (found) windows[plain] = trimLeadingEmpty(found);
  }
  // The all-time window starts when the account did; a shorter window that reaches further back is padded.
  const born = windows.allTime?.accountValueHistory[0]?.[0];
  if (born !== undefined)
    for (const key of ['day', 'week', 'month'] as const) {
      const found = windows[key];
      if (found) windows[key] = startNoEarlier(found, born);
    }
  return { windows, scope: hasPerp ? 'perp' : 'all' };
}

/**
 * A window whose leading zero lies before the account existed (`born`, ms), with that zero moved up to `born`.
 * Hyperliquid opens a young account's week and month windows with one zero at the window's start (a 5-day-old vault:
 * a zero 30 days back, then its first funded point, live 2027-01-01): left there, a chart draws a flat $0 line over
 * weeks before the vault existed and the record looks older than it is. The zero itself stays (trimLeadingEmpty).
 */
export function startNoEarlier(period: PortfolioPeriod, born: number): PortfolioPeriod {
  const [first, next] = period.accountValueHistory;
  if (!first || Number(first[1]) !== 0 || first[0] >= born || (next && next[0] <= born)) return period;
  const at = first[0];
  const move = ([ms, value]: [number, string]): [number, string] => [ms === at ? born : ms, value];
  return {
    ...period,
    accountValueHistory: period.accountValueHistory.map(move),
    pnlHistory: period.pnlHistory.map(move),
  };
}

/**
 * A window from the last empty point before the account first held money: Hyperliquid pads a young account's windows
 * with zeros back to the window's start, which would date the record before the vault existed (and, divided by, makes
 * a return infinite: B4). The last zero is kept: the PnL made between it and the first funded point belongs to the
 * record.
 */
export function trimLeadingEmpty(period: PortfolioPeriod): PortfolioPeriod {
  const first = period.accountValueHistory.findIndex(([, value]) => Number(value) !== 0);
  if (first < 0) return { ...period, accountValueHistory: [], pnlHistory: [] };
  if (first <= 1) return period;
  const from = period.accountValueHistory[first - 1][0];
  return {
    ...period,
    accountValueHistory: period.accountValueHistory.slice(first - 1),
    pnlHistory: period.pnlHistory.filter(([ms]) => ms >= from),
  };
}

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
 * falls below −100 % and the index turns negative. With this base a step can lose at most everything.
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

/** The PnL index of a raw `portfolio` answer as a line: what `returns.ts` and `drawdown.ts` read for a HyperCore account. */
export function pnlIndex(raw: PortfolioRaw): Point[] {
  const { windows } = portfolioWindows(raw);
  return historyFromPortfolio({ allTime: windows.allTime, month: windows.month, week: windows.week }).map((p) => ({
    time: p.time,
    value: p.sharePrice,
  }));
}

export type Windows<T> = { day: T; week: T; month: T; all: T };

/** The window's trading PnL (last − first of `pnlHistory`) and volume, USD; null where the answer lacks the window. */
export function windowFigures(raw: PortfolioRaw | null): {
  pnl: Windows<number | null>;
  volume: Windows<number | null>;
} {
  const empty = (): Windows<number | null> => ({ day: null, week: null, month: null, all: null });
  const pnl = empty();
  const volume = empty();
  if (!raw) return { pnl, volume };
  const { windows } = portfolioWindows(raw);
  for (const w of ['day', 'week', 'month', 'all'] as Period[]) {
    const v = windows[PERIOD_KEYS[w]];
    if (!v) continue;
    const ph = v.pnlHistory;
    if (ph.length) pnl[w] = Number(ph[ph.length - 1][1]) - Number(ph[0][1]);
    if (v.vlm !== undefined) volume[w] = Number(v.vlm);
  }
  return { pnl, volume };
}

/** The USD lines a chart draws: `pnl` (trading PnL) or `tvl` (account value), the windows stitched finest-last. */
export function portfolioSeries(raw: PortfolioRaw | null, metric: 'pnl' | 'tvl'): Point[] {
  if (!raw) return [];
  const { windows } = portfolioWindows(raw);
  const out = new Map<number, number>();
  for (const key of ['allTime', 'month', 'week', 'day'] as const) {
    const v = windows[key];
    const rows = (metric === 'pnl' ? v?.pnlHistory : v?.accountValueHistory) ?? [];
    for (const [ms, value] of rows) out.set(Math.floor(ms / 1000), Number(value));
  }
  return [...out].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }));
}

/**
 * The last account value of a raw answer, trying `keys` in order: `perpAllTime` is the address's own perp account,
 * `allTime` the vault as Hyperliquid reports it; the two differ only for a parent vault, whose `allTime` includes its
 * children (HLP: 140 M vs 7.7 M, live 2026-12-28). Null when no window answers.
 */
export function lastAccountValue(
  raw: PortfolioRaw | null,
  keys: readonly string[] = ['perpAllTime', 'allTime'],
): number | null {
  if (!raw) return null;
  for (const key of keys) {
    const all = raw.find(([k]) => k === key)?.[1]?.accountValueHistory ?? [];
    const last = all.length ? Number(all[all.length - 1][1]) : NaN;
    if (Number.isFinite(last)) return last;
  }
  return null;
}
