import { windowed, type HistoryPoint } from './metrics';
import { portfolioWindows, type PortfolioPeriod } from './portfolio';

/**
 * The three lines a vault page charts, for either source, over the same four periods Hyperliquid's own vault page has:
 *  - pnl: USD made by trading since the start of the period (it starts at $0; deposits and withdrawals excluded);
 *  - value: the vault's size in USD (account value / TVL), deposits and withdrawals included;
 *  - index: the time-weighted return line (our share price, Hyperliquid's PnL index from historyFromPortfolio), which
 *    the chart shows as the change from the period start;
 *  - price (our vaults only): the share price itself, read from the contract, for depositors.
 */

export const CHART_PERIODS = ['day', 'week', 'month', 'allTime'] as const;
export type ChartPeriod = (typeof CHART_PERIODS)[number];
/** Days each period covers; null since launch. */
export const PERIOD_DAYS: Record<ChartPeriod, number | null> = { day: 1, week: 7, month: 30, allTime: null };

export type Series = { time: number; value: number }[];
export type PerfSeries = { pnl: Series; value: Series; index: Series; price?: Series };

const DAY = 86_400;
const cut = <P extends { time: number }>(points: readonly P[], period: ChartPeriod) => {
  const days = PERIOD_DAYS[period];
  return windowed(points, days === null ? null : days * DAY);
};

/** Our vaults without `portfolio` (the devnet, or the info API down): the share-price samples (sharePrice, nav,
 *  earned) cut to the period, the PnL from `earned` (an approximation of trading PnL, metrics.cumulativeEarned). */
export function seriesFromHistory(points: readonly HistoryPoint[], period: ChartPeriod): PerfSeries {
  const shown = cut(points, period);
  const start = shown[0]?.earned ?? 0;
  const price = shown.map((p) => ({ time: p.time, value: p.sharePrice }));
  return {
    pnl: shown.map((p) => ({ time: p.time, value: p.earned - start })),
    value: shown.map((p) => ({ time: p.time, value: p.nav })),
    index: price,
    price,
  };
}

/**
 * Any HyperCore account (a Hyperliquid vault, or one of our vault contracts, which own the account at their address):
 * `portfolio` for the PnL and account value, from the `perp*` windows when the answer has them (portfolioWindows: the
 * plain ones count spot HYPE kept for gas at USD value). Each period is its own series from Hyperliquid, its
 * pnlHistory starting near 0; the first value is taken off so the line starts at exactly $0. The return is the
 * stitched PnL index (historyFromPortfolio) cut to the same span, and `sharePrice` (our vaults: contract reads) is cut
 * to it as the fourth line.
 */
export function seriesFromPortfolio(
  portfolio: readonly (readonly [string, PortfolioPeriod])[],
  index: readonly { time: number; value: number }[],
  period: ChartPeriod,
  sharePrice?: readonly { time: number; value: number }[],
): PerfSeries {
  const found = portfolioWindows(portfolio).windows[period];
  const pnl = found?.pnlHistory ?? [];
  const start = pnl.length ? Number(pnl[0][1]) : 0;
  return {
    pnl: pnl.map(([ms, v]) => ({ time: Math.floor(ms / 1000), value: Number(v) - start })),
    value: (found?.accountValueHistory ?? []).map(([ms, v]) => ({ time: Math.floor(ms / 1000), value: Number(v) })),
    index: cut(index, period),
    ...(sharePrice ? { price: cut(sharePrice, period) } : {}),
  };
}

/** Last minus first (a period's PnL in USD); null under two points. */
export const changeOf = (series: Series): number | null =>
  series.length >= 2 ? series[series.length - 1].value - series[0].value : null;

/** Last over first, less one (a period's return from the index); null under two points or from zero. */
export const ratioOf = (series: Series): number | null =>
  series.length >= 2 && series[0].value > 0 ? series[series.length - 1].value / series[0].value - 1 : null;

/**
 * The series with a point inserted wherever the line crosses zero (linear between its neighbours), so a chart that
 * fills above zero in one colour and below in another changes colour exactly at the crossing.
 */
export function withZeroCrossings(series: Series): Series {
  const out: Series = [];
  series.forEach((p, i) => {
    const prev = series[i - 1];
    if (prev && ((prev.value < 0 && p.value > 0) || (prev.value > 0 && p.value < 0))) {
      const share = prev.value / (prev.value - p.value);
      out.push({ time: prev.time + (p.time - prev.time) * share, value: 0 });
    }
    out.push(p);
  });
  return out;
}
