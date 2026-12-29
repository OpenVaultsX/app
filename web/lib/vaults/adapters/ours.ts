import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import { isTestCase } from '@/lib/config/testCases';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { VaultSummary } from '@/lib/hooks/useVaults';
import { depositState } from '@/lib/math/deposits';
import { depositorFigures } from '@/lib/math/depositors';
import { lineFigures } from '@/lib/math/figures';
import { dayFlow } from '@/lib/math/flows';
import { pnlIndex, windowFigures, type PortfolioRaw } from '@/lib/math/portfolio';
import { votwOf } from '@/lib/math/ranking';
import { ageDays as ageDaysOf } from '@/lib/math/record';
import { toPoints, type HistoryPoint, type Point } from '@/lib/math/series';
import { leaderStake as stakeOf } from '@/lib/math/stake';
import { avatarSrc, type VaultProfile } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';

import { isEmptyVault } from '../empty';
import {
  flowRowsOf,
  holderResults,
  rankableOf,
  type GapField,
  type GapReason,
  type LeaderProfile,
  type VaultStats,
} from '../stats';

/**
 * The one place one of our vaults becomes VaultStats on the direct path (the indexer not answering): the contract's
 * summary and terms, the event-log history (share price, holders, deposits and withdrawals), the vault's HyperCore
 * account `portfolio` and the leader's VaultProfileRegistry text. Definitions per field are on the type in stats.ts; every
 * figure is `lib/math` over those reads, the same functions the indexer runs.
 *
 * Returns (`month`, `sinceLaunch`, drawdowns, `history`) come from the PnL index of the account's `portfolio`, the
 * same time-weighted return Hyperliquid's vaults get, so rankings compare like with like. Without a portfolio to read
 * (`portfolio` undefined: the devnet) they come from the share-price samples.
 */
export type PortfolioState = { status: 'ready'; raw: PortfolioRaw } | { status: 'loading' | 'error' };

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
  const returns = returnFigures(points, portfolio, history ? 'noRecord' : 'loading');
  const strict = v.state.mode === TradingMode.Strict;
  const tvl = v.netAssets !== null ? usdcToNumber(v.netAssets) : 0;
  const price = v.sharePrice !== null ? sharesToNumber(v.sharePrice) : null;
  const empty = isEmptyVault(v.netAssets);
  // The leader's stake from the contract's own `balanceOf(leader)` first: the event log it used to come from is a
  // single eth_getLogs over the vault's whole life, which the public RPC refuses past 1000 blocks (knowledge E1), so
  // a vault older than a quarter of an hour showed "—" although the leader held every share.
  const fromLog = history
    ? (history.depositors.find((d) => sameAddress(d.account, v.state.leader))?.shares ?? 0n)
    : null;
  const leaderShares = v.leaderShares ?? fromLog;
  const stake = leaderShares === null ? null : (stakeOf(leaderShares, v.state.totalSupply) ?? 0);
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
  const createdAt = points[0]?.time ?? returns.createdAt;
  // The contract's verdict on the same rule as native vaults: stopped is closed, a contract that would refuse
  // (not activated, or the leader at their minimum share) is refused.
  const ourDeposits = depositState({
    kind: strict ? 'public' : 'api',
    address: v.address,
    leader: v.state.leader,
    relationship: null,
    isClosed: v.state.emergency,
    allowDeposits: !v.depositsClosed && !v.state.emergency,
  });
  const base: VaultStats = {
    address: v.address,
    name: v.name,
    leader: v.state.leader,
    mode: strict ? 'public' : 'api',
    relationship: null,
    stopped: v.state.emergency,
    depositsClosed: v.depositsClosed,
    depositState: ourDeposits.state,
    depositReason: ourDeposits.reason,
    tvl,
    sharePrice: price,
    day: empty ? null : returns.day,
    week: empty ? null : returns.week,
    month: empty ? null : returns.month,
    sinceLaunch: empty ? null : returns.sinceLaunch,
    maxDrawdown: empty ? null : returns.maxDrawdown,
    monthDrawdown: empty ? null : returns.monthDrawdown,
    createdAt,
    ageDays: ageDaysOf(createdAt, now),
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
    flowDay: history ? dayFlow(flowRowsOf(history.activity), now) : null,
    pnlMonth: returns.pnlMonth,
    mine,
    profile: profileOf(profile),
    testCase: isTestCase(v.address),
    gaps,
  };
  return { ...base, votw: votwOf(rankableOf(base)) };
}

type ReturnFigures = {
  day: number | null;
  week: number | null;
  month: number | null;
  sinceLaunch: number | null;
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  pnlMonth: number | null;
  history: Point[];
  createdAt: number | null;
  gap: GapReason;
};

/** The line's figures (lib/math/figures), `all` under the name the stats carry. */
function figuresOf(history: readonly Point[]) {
  const { all, ...rest } = lineFigures(history);
  return { ...rest, sinceLaunch: all };
}

/** The return figures of one of our vaults: from the portfolio's PnL index, or from share-price samples (devnet). */
export function returnFigures(
  samples: readonly HistoryPoint[],
  portfolio: PortfolioState | undefined,
  samplesGap: GapReason = 'noRecord',
): ReturnFigures {
  if (portfolio === undefined) {
    const history = toPoints(samples);
    return { ...figuresOf(history), pnlMonth: null, history, createdAt: history[0]?.time ?? null, gap: samplesGap };
  }
  if (portfolio.status !== 'ready')
    return {
      day: null,
      week: null,
      month: null,
      sinceLaunch: null,
      maxDrawdown: null,
      monthDrawdown: null,
      pnlMonth: null,
      history: [],
      createdAt: null,
      gap: portfolio.status === 'error' ? 'unavailable' : 'loading',
    };
  const history = pnlIndex(portfolio.raw);
  return {
    ...figuresOf(history),
    pnlMonth: windowFigures(portfolio.raw).pnl.month,
    history,
    createdAt: history[0]?.time ?? null,
    gap: 'noRecord',
  };
}

/** The wallet's result in one of our vaults, from its history (null when not loaded or not a holder). */
export function ourHolding(history: VaultHistory | undefined, price: number | null, user: Address) {
  if (!history || price === null) return null;
  return holderResults(history.holderEvents, price, '').find((r) => sameAddress(r.account, user)) ?? null;
}
