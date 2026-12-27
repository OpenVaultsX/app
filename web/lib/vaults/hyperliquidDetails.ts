import type { HistoryPoint } from '@/lib/performance/metrics';
import { historyFromPortfolio, type PortfolioPeriod } from '@/lib/performance/portfolio';

import { monthFromApr, monthValues, pathFigures } from './listing';

/** The parts of Hyperliquid's `vaultDetails` answer the vault page computes its figures from. */
export type HyperliquidDetailsInput = {
  apr: number;
  portfolio: [string, PortfolioPeriod][];
};

export type HyperliquidVaultFigures = {
  /** The stitched history with its PnL index (`sharePrice`), oldest first. */
  history: HistoryPoint[];
  /** USD: the latest account value. */
  tvl: number;
  /** 30-day return as Discover shows it: Hyperliquid's APR × 30 / 365. */
  month: number | null;
  /** Largest fall from a peak over the last 30 days, as Discover computes it from the month PnL (0.12 = −12%). */
  drawdown: number | null;
};

/** The key figures of a native Hyperliquid vault's page, on the same definitions as its row in Discover. */
export function hyperliquidVaultFigures(details: HyperliquidDetailsInput): HyperliquidVaultFigures {
  const periods = Object.fromEntries(details.portfolio) as Partial<Record<string, PortfolioPeriod>>;
  const history = historyFromPortfolio({ allTime: periods.allTime, month: periods.month, week: periods.week });
  const tvl = history.at(-1)?.nav ?? 0;
  const monthPnl = (periods.month?.pnlHistory ?? []).map(([, pnl]) => Number(pnl));
  return {
    history,
    tvl,
    month: monthFromApr(details.apr),
    drawdown: pathFigures(monthValues(monthPnl, tvl)).drawdown,
  };
}
