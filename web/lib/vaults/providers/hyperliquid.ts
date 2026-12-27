import { CHART_PERIODS, seriesFromPortfolio, type ChartPeriod, type PerfSeries } from '@/lib/performance/perfSeries';
import { portfolioWindows } from '@/lib/performance/portfolio';

import type { VaultDetail } from '../detail';
import type { HyperliquidDetailInput, VaultProvider } from './types';

/** Hyperliquid's own vaults: vaultDetails' `portfolio` (the same series as `portfolio{user: vault}`, live) and its
 *  PnL index; no share price (equity is kept per depositor). */
export const hyperliquidProvider: VaultProvider<HyperliquidDetailInput> = {
  kind: 'hyperliquid',
  detail: (input): VaultDetail => {
    const raw = input.portfolio ?? [];
    const byPeriod = Object.fromEntries(
      CHART_PERIODS.map((p) => [p, seriesFromPortfolio(raw, input.index, p)]),
    ) as Record<ChartPeriod, PerfSeries>;
    return {
      kind: 'hyperliquid',
      series: {
        byPeriod,
        source: 'portfolio',
        scope: input.portfolio ? portfolioWindows(input.portfolio).scope : null,
        priceSamples: null,
        status: input.portfolio ? 'ready' : input.failed ? 'error' : 'loading',
      },
      account: input.account,
      leader: null,
      gaps: input.portfolio ? {} : { series: input.failed ? 'unavailable' : 'loading' },
    };
  },
};
