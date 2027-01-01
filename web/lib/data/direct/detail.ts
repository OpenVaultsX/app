import { referralCode } from '@/lib/config/network';
import {
  CHART_PERIODS,
  seriesFromHistory,
  seriesFromPortfolio,
  type ChartPeriod,
  type PerfSeries,
  type Series,
} from '@/lib/math/perfSeries';
import { historyFromPortfolio, portfolioWindows, type PortfolioPeriod } from '@/lib/math/portfolio';
import type { HistoryPoint } from '@/lib/math/series';
import type { CoreAccountView } from '@/lib/types/core';
import type { GapReason } from '@/lib/vaults/stats';

import type { DetailSeries, LeaderData, PortfolioState, VaultDetail } from '../model';

/**
 * A vault's VaultDetail from the direct reads (the hooks in ../detail.ts make them, each the shared cache entry the
 * page reads anyway): pure functions, tested on recorded answers. Per kind (web/docs/APP_MAP.md):
 *  - ours (`public`, `api`): the account's `portfolio`, the share-price samples and the price now, the HyperCore
 *    account; an API vault adds the referral its key sets (V11);
 *  - Hyperliquid's: vaultDetails' `portfolio` (the same series as `portfolio{user: vault}`, live) and its PnL index; no
 *    share price (equity is kept per depositor).
 */

/** Our vaults (`public` and `api`): contract reads, share-price samples and the vault's HyperCore account. */
export type OurDetailInput = {
  /** The account's `portfolio`; undefined where none exists. */
  portfolio: PortfolioState | undefined;
  /** Share-price samples from HyperEVM blocks (useVaultHistory); undefined while loading. */
  samples: { points: readonly HistoryPoint[]; asked: number; failed: number } | undefined;
  samplesFailed: boolean;
  /** The contract's `sharePrice()` now (USDC per share), appended as the line's last point. */
  sharePriceNow: number | null;
  /** Unix seconds. */
  now: number;
  account: CoreAccountView | null;
  /** API vaults: the platform referral's status on the account (undefined: not read yet). */
  referral?: { loading: boolean; status: 'set' | 'notSet' | 'notApplicable' | undefined; enabled: boolean };
};

/** Hyperliquid's own vaults: vaultDetails (its `portfolio` and the PnL index) and the account. */
export type HyperliquidDetailInput = {
  portfolio: readonly (readonly [string, PortfolioPeriod])[] | undefined;
  /** The stitched PnL index (lib/vaults/hyperliquid `history`). */
  index: readonly { time: number; value: number }[];
  failed: boolean;
  account: CoreAccountView | null;
};

const byPeriod = (of: (period: ChartPeriod) => PerfSeries) =>
  Object.fromEntries(CHART_PERIODS.map((p) => [p, of(p)])) as Record<ChartPeriod, PerfSeries>;

/** The share-price line: the HyperEVM samples, then the contract's price now (so a fresh vault still has a line). */
function sharePriceLine(input: Pick<OurDetailInput, 'samples' | 'sharePriceNow' | 'now'>): Series {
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
 * fourth line for depositors. Without a portfolio everything comes from share-price samples.
 */
function ourSeries(input: OurDetailInput): DetailSeries {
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

/** The referral state of an API vault's account (V11: a code cuts its fees by 4%; set by the API key). A code
 *  Hyperliquid would not take for this vault (lib/data/account `notApplicable`) is reported as such, not as missing. */
function referralState(referral: OurDetailInput['referral']): LeaderData['referral'] {
  if (!referral?.enabled) return { status: 'off' };
  if (referral.status === 'set') return { status: 'set', code: referralCode };
  if (referral.status === 'notSet') return { status: 'missing' };
  if (referral.status === 'notApplicable') return { status: 'notApplicable' };
  return { status: 'loading' };
}

/**
 * One of our vaults. Public (Strict): every order goes through the contract, so the contract is complete for money,
 * shares and rules, and there is no API key, so no referral code to set. API (Agent): the contract cannot see orders
 * or fills, so the HyperCore account is the only source of trading data, and the leader's key sets the referral code.
 */
export function ourDetail(kind: 'public' | 'api', input: OurDetailInput): VaultDetail {
  const series = ourSeries(input);
  const gaps: VaultDetail['gaps'] = {};
  const seriesGap: GapReason | undefined =
    input.portfolio?.status === 'error' ? 'unavailable' : input.portfolio?.status === 'loading' ? 'loading' : undefined;
  if (seriesGap) gaps.series = seriesGap;
  if (input.samplesFailed && !input.samples) gaps.sharePrice = 'unavailable';
  if (!input.account) gaps.account = 'loading';
  const leader = kind === 'api' ? { referral: referralState(input.referral) } : null;
  return { kind, series, account: input.account, leader, gaps };
}

/** One of Hyperliquid's own vaults. */
export function hyperliquidDetail(input: HyperliquidDetailInput): VaultDetail {
  const raw = input.portfolio ?? [];
  return {
    kind: 'hyperliquid',
    series: {
      byPeriod: byPeriod((p) => seriesFromPortfolio(raw, input.index, p)),
      source: 'portfolio',
      scope: input.portfolio ? portfolioWindows(input.portfolio).scope : null,
      priceSamples: null,
      status: input.portfolio ? 'ready' : input.failed ? 'error' : 'loading',
    },
    account: input.account,
    leader: null,
    gaps: input.portfolio ? {} : { series: input.failed ? 'unavailable' : 'loading' },
  };
}
