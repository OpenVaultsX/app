import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import { isTestCase } from '@/lib/config/testCases';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { HistoryPoint } from '@/lib/performance/metrics';
import type { VaultSummary } from '@/lib/hooks/useVaults';
import { maxDrawdown as indexDrawdown } from '@/lib/performance/metrics';
import { historyFromPortfolio, portfolioWindows, type PortfolioPeriod } from '@/lib/performance/portfolio';
import { avatarSrc, type VaultProfile } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';

import { isEmptyVault } from '../empty';
import { monthReturn } from './hyperliquid';
import {
  DAY,
  dayFlow,
  depositorFigures,
  holderResults,
  pathStats,
  returnOverWindow,
  WEEK,
  windowDrawdown,
  type GapField,
  type GapReason,
  type LeaderProfile,
  type VaultStats,
} from '../stats';

/**
 * The one place one of our vaults becomes VaultStats: the contract's summary and terms, the event-log history
 * (share price, holders, deposits and withdrawals), the vault's HyperCore account `portfolio` and the leader's
 * VaultProfiles text. Definitions per field are on the type in stats.ts.
 *
 * Returns (`month`, `sinceLaunch`, drawdowns, `history`) come from the PnL index of the account's `portfolio`, the
 * same time-weighted return Hyperliquid's vaults get (adapters/hyperliquid.ts `monthReturn`), so rankings compare like
 * with like. Without a portfolio to read (`portfolio` undefined: the devnet) they come from the share-price samples.
 */
export type PortfolioState =
  { status: 'ready'; raw: readonly (readonly [string, PortfolioPeriod])[] } | { status: 'loading' | 'error' };

export type OurVaultInput = {
  vault: VaultSummary;
  /** Undefined while the event log loads. */
  history: VaultHistory | undefined;
  /** The per-vault terms (undefined until read). */
  terms: {
    feeBps?: number;
    lockupSeconds?: number;
    exposureCapBps?: number;
    markets?: readonly number[];
  };
  profile: VaultProfile | undefined;
  /** The account's `portfolio` (sources/account readPortfolio); undefined where there is none (the devnet). */
  portfolio?: PortfolioState;
  now: number;
  marketLabel: (asset: number) => string;
  mine?: number;
};

const profileOf = (written: VaultProfile | undefined): LeaderProfile | null =>
  written && written.name !== ''
    ? {
        name: written.name,
        headline: written.headline,
        pitch: written.pitch,
        avatar: avatarSrc(written.avatar),
        accent: Number(written.accent),
      }
    : null;

export function ourVaultStats({
  vault: v,
  history,
  terms,
  profile,
  portfolio,
  now,
  marketLabel,
  mine,
}: OurVaultInput): VaultStats {
  const points = history?.points ?? [];
  const returns = returnFigures(points, portfolio, now, history ? 'noRecord' : 'loading');
  const strict = v.state.mode === TradingMode.Strict;
  const tvl = v.netAssets !== null ? usdcToNumber(v.netAssets) : 0;
  const price = v.sharePrice !== null ? sharesToNumber(v.sharePrice) : null;
  const empty = isEmptyVault(v.netAssets);
  const path = pathStats(points, now);
  const supply = sharesToNumber(v.state.totalSupply);
  const leaderShares = history?.depositors.find((d) => sameAddress(d.account, v.state.leader));
  const stake = leaderShares && supply > 0 ? sharesToNumber(leaderShares.shares) / supply : history ? 0 : null;
  const results =
    history && price !== null ? holderResults(history.holderEvents, price, v.state.leader, feeHolders) : null;
  const figures = results ? depositorFigures(results) : null;
  const recordGap: GapReason = history ? 'noRecord' : 'loading';
  const gaps: Partial<Record<GapField, GapReason>> = {
    day: returns.gap,
    week: returns.gap,
    month: returns.gap,
    sinceLaunch: returns.gap,
    maxDrawdown: returns.gap,
    monthDrawdown: returns.gap,
    ageDays: recordGap,
    history: returns.gap,
    leaderStake: 'loading',
    depositors: 'loading',
    inProfit: recordGap,
    medianResult: recordGap,
    flowDay: 'loading',
    feeBps: 'loading',
    lockupSeconds: 'loading',
  };
  return {
    address: v.address,
    name: v.name,
    leader: v.state.leader,
    mode: strict ? 'public' : 'api',
    stopped: v.state.emergency,
    depositsClosed: v.depositsClosed,
    tvl,
    sharePrice: price,
    day: empty ? null : returns.day,
    week: empty ? null : returns.week,
    month: empty ? null : returns.month,
    sinceLaunch: empty ? null : returns.sinceLaunch,
    maxDrawdown: empty ? null : returns.maxDrawdown,
    monthDrawdown: empty ? null : returns.monthDrawdown,
    createdAt: path.createdAt ?? returns.createdAt,
    ageDays:
      path.ageDays ?? (returns.createdAt !== null ? Math.max(0, Math.floor((now - returns.createdAt) / DAY)) : null),
    leaderStake: stake,
    leaderStakeUsd: stake !== null ? stake * tvl : null,
    depositors: results ? results.length : null,
    inProfit: figures?.inProfit ?? null,
    medianResult: figures?.median ?? null,
    feeBps: terms.feeBps ?? null,
    lockupSeconds: terms.lockupSeconds ?? null,
    markets: strict && terms.markets ? terms.markets.map(marketLabel) : null,
    exposureCapBps: strict && terms.exposureCapBps !== undefined ? terms.exposureCapBps : null,
    history: returns.history,
    flowDay: history ? dayFlow(history.activity, now) : null,
    mine,
    profile: profileOf(profile),
    testCase: isTestCase(v.address),
    gaps,
  };
}

type ReturnFigures = {
  day: number | null;
  week: number | null;
  month: number | null;
  sinceLaunch: number | null;
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  history: { time: number; value: number }[];
  createdAt: number | null;
  gap: GapReason;
};

/** The return figures of one of our vaults: from the portfolio's PnL index, or from share-price samples (devnet). The
 *  24-hour and 7-day returns come from the same series as the month (stats.ts `returnOverWindow`). */
export function returnFigures(
  samples: readonly HistoryPoint[],
  portfolio: PortfolioState | undefined,
  now: number,
  samplesGap: GapReason = 'noRecord',
): ReturnFigures {
  if (portfolio === undefined) {
    const path = pathStats(samples, now);
    const history = samples.map((p) => ({ time: p.time, value: p.sharePrice }));
    return {
      day: returnOverWindow(history, DAY),
      week: returnOverWindow(history, WEEK),
      month: path.month,
      sinceLaunch: path.sinceLaunch,
      maxDrawdown: path.maxDrawdown,
      monthDrawdown: windowDrawdown(history, 30 * DAY),
      history,
      createdAt: path.createdAt,
      gap: samplesGap,
    };
  }
  if (portfolio.status !== 'ready')
    return {
      day: null,
      week: null,
      month: null,
      sinceLaunch: null,
      maxDrawdown: null,
      monthDrawdown: null,
      history: [],
      createdAt: null,
      gap: portfolio.status === 'error' ? 'unavailable' : 'loading',
    };
  const { windows } = portfolioWindows(portfolio.raw);
  const index = historyFromPortfolio({ allTime: windows.allTime, month: windows.month, week: windows.week });
  const history = index.map((p) => ({ time: p.time, value: p.sharePrice }));
  const enough = index.length >= 2;
  return {
    day: returnOverWindow(history, DAY),
    week: returnOverWindow(history, WEEK),
    month: monthReturn(index),
    sinceLaunch:
      enough && index[0].sharePrice > 0 ? index[index.length - 1].sharePrice / index[0].sharePrice - 1 : null,
    maxDrawdown: enough ? indexDrawdown(index) : null,
    monthDrawdown: windowDrawdown(history, 30 * DAY),
    history,
    createdAt: index[0]?.time ?? null,
    gap: 'noRecord',
  };
}

/** The wallet's result in one of our vaults, from its history (null when not loaded or not a holder). */
export function ourHolding(history: VaultHistory | undefined, price: number | null, user: Address) {
  if (!history || price === null) return null;
  return holderResults(history.holderEvents, price, '').find((r) => sameAddress(r.account, user)) ?? null;
}
