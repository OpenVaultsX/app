import {
  CHART_PERIODS,
  seriesFromHistory,
  seriesFromPortfolio,
  type ChartPeriod,
  type PerfSeries,
  type Series,
} from '@/lib/performance/perfSeries';
import { historyFromPortfolio, portfolioWindows } from '@/lib/performance/portfolio';

import type { DetailSeries, VaultDetail } from '../detail';
import type { GapReason } from '../stats';
import type { OurDetailInput } from './types';

const byPeriod = (of: (period: ChartPeriod) => PerfSeries) =>
  Object.fromEntries(CHART_PERIODS.map((p) => [p, of(p)])) as Record<ChartPeriod, PerfSeries>;

/** The share-price line: the HyperEVM samples, then the contract's price now (so a fresh vault still has a line). */
export function sharePriceLine(input: Pick<OurDetailInput, 'samples' | 'sharePriceNow' | 'now'>): Series {
  const line = (input.samples?.points ?? []).map((p) => ({ time: p.time, value: p.sharePrice }));
  const last = line.at(-1);
  if (input.sharePriceNow !== null && input.sharePriceNow > 0 && (!last || input.now > last.time))
    line.push({ time: input.now, value: input.sharePriceNow });
  return line;
}

/**
 * The chart of one of our vaults. PnL, account value and return come from the vault's HyperCore account `portfolio`
 * (perp windows: the plain ones would count the HYPE kept for gas), exactly as Hyperliquid's vault page charts its own
 * vaults; the contract has no trading data for API vaults at all. The share price, read from the contract, is the
 * fourth line for depositors. Without a portfolio (the devnet) everything comes from share-price samples.
 */
export function ourSeries(input: OurDetailInput): DetailSeries {
  const price = sharePriceLine(input);
  const priceSamples = input.samples ? { asked: input.samples.asked, failed: input.samples.failed } : null;
  const portfolio = input.portfolio;
  if (portfolio === undefined) {
    const points = input.samples?.points ?? [];
    return {
      byPeriod: byPeriod((p) => seriesFromHistory(points, p)),
      source: 'chain-samples',
      scope: null,
      priceSamples,
      status: input.samples ? 'ready' : input.samplesFailed ? 'error' : 'loading',
    };
  }
  if (portfolio.status === 'ready') {
    const { windows, scope } = portfolioWindows(portfolio.raw);
    const index = historyFromPortfolio({ allTime: windows.allTime, month: windows.month, week: windows.week }).map(
      (p) => ({ time: p.time, value: p.sharePrice }),
    );
    return {
      byPeriod: byPeriod((p) => seriesFromPortfolio(portfolio.raw, index, p, price)),
      source: 'portfolio',
      scope,
      priceSamples,
      status: 'ready',
    };
  }
  // No portfolio yet (or the info API failed): the share price alone, and the status says why the rest is missing.
  return {
    byPeriod: byPeriod((p) => ({ ...seriesFromPortfolio([], [], p, price) })),
    source: 'chain-samples',
    scope: null,
    priceSamples,
    status: portfolio.status === 'error' ? (price.length >= 2 ? 'ready' : 'error') : 'loading',
  };
}

/** The parts both of our kinds share; `public.ts` and `api.ts` add what differs. */
export function ourDetail(kind: 'public' | 'api', input: OurDetailInput): VaultDetail {
  const series = ourSeries(input);
  const gaps: VaultDetail['gaps'] = {};
  const seriesGap: GapReason | undefined =
    input.portfolio?.status === 'error' ? 'unavailable' : input.portfolio?.status === 'loading' ? 'loading' : undefined;
  if (seriesGap) gaps.series = seriesGap;
  if (input.samplesFailed && !input.samples) gaps.sharePrice = 'unavailable';
  if (!input.account) gaps.account = 'loading';
  return { kind, series, account: input.account, leader: null, gaps };
}
