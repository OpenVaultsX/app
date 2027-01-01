import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import { isTestCase } from '@/lib/config/testCases';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { VaultSummary } from '@/lib/hooks/useVaultList';
import { depositState } from '@/lib/math/deposits';
import { depositorFigures } from '@/lib/math/depositors';
import { lineFigures } from '@/lib/math/figures';
import { dayFlow } from '@/lib/math/flows';
import { pnlIndex, windowFigures } from '@/lib/math/portfolio';
import { votwOf } from '@/lib/math/ranking';
import { ageDays as ageDaysOf } from '@/lib/math/record';
import { toPoints, type HistoryPoint, type Point } from '@/lib/math/series';
import { leaderStake as stakeOf } from '@/lib/math/stake';
import { avatarSrc, type VaultProfile } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';
import { isEmptyVault } from '@/lib/vaults/empty';
import { hyperliquidLockupSeconds, type HyperliquidDetailFigures } from '@/lib/vaults/hyperliquid';
import type { ListedVault } from '@/lib/vaults/listing';
import {
  flowRowsOf,
  holderResults,
  rankableOf,
  type GapField,
  type GapReason,
  type LeaderProfile,
  type VaultStats,
} from '@/lib/vaults/stats';

import type { PortfolioState } from '../model';

/**
 * VaultStats from the direct reads, when the indexer is not answering (the lists' direct path, ../stats.ts; the
 * Hyperliquid vault page). One function per kind: our vaults from the contract's summary and terms, the event log,
 * the account's `portfolio` and the leader's profile; Hyperliquid's from the stats file and vaultDetails. Every figure
 * is `lib/math` over those reads, the same functions the indexer runs (whose answer becomes VaultStats in
 * ../apply.ts `statsOf`); a figure the sources do not give stays null with a reason in `gaps`.
 */

/* ------------------------------------------------------------------------------------------- our vaults */

/**
 * One of our vaults as VaultStats on the direct path (the indexer not answering): the contract's
 * summary and terms, the event-log history (share price, holders, deposits and withdrawals), the vault's HyperCore
 * account `portfolio` and the leader's VaultProfileRegistry text. Definitions per field are on the type in stats.ts; every
 * figure is `lib/math` over those reads, the same functions the indexer runs.
 *
 * Returns (`month`, `sinceLaunch`, drawdowns, `history`) come from the PnL index of the account's `portfolio`, the
 * same time-weighted return Hyperliquid's vaults get, so rankings compare like with like. Without a portfolio to read
 * (`portfolio` undefined) they come from the share-price samples.
 */

type OurVaultInput = {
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
  /** The account's `portfolio` (lib/data/account readPortfolio); undefined where there is none. */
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

/** The return figures of one of our vaults: from the portfolio's PnL index, or from share-price samples. */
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

/* ------------------------------------------------------------------------------------ Hyperliquid's vaults */

/**
 * A native Hyperliquid vault from two Hyperliquid sources: the stats file (stats-data.hyperliquid.xyz/<Network>/vaults,
 * `fromHyperliquid` in lib/vaults/listing.ts: name, leader, TVL, APR, creation time and the relationship, for every
 * vault at once) and vaultDetails (lib/vaults/hyperliquid `hyperliquidDetailFigures`).
 */

/** What the vault page knows without the stats file: vaultDetails' own identity fields. */
type HyperliquidIdentity = {
  address: Address;
  name: string;
  leader: Address;
  relationship: 'normal' | 'parent' | 'child' | string;
};

/** How far vaultDetails has got for a vault. */
export type DetailsState = { status: 'ready'; figures: HyperliquidDetailFigures } | { status: 'loading' | 'error' };

/**
 * A Hyperliquid vault as VaultStats, from its stats-file row (`row`, null when the stats file has not loaded: the
 * vault page) and its vaultDetails (`details`). `now`: unix seconds, for the age.
 */
export function hyperliquidStats(
  identity: HyperliquidIdentity,
  row: ListedVault | null,
  details: DetailsState,
  now: number,
  mine?: number,
): VaultStats {
  const f = details.status === 'ready' ? details.figures : null;
  const pending: GapReason = details.status === 'error' ? 'unavailable' : 'loading';
  const tvl = row?.tvl ?? f?.tvl ?? 0;
  const createdAt = row?.createdAt ?? null;
  const gaps: Partial<Record<GapField, GapReason>> = {
    sharePrice: 'hlNoShares',
    medianResult: 'hlNotGiven',
    flowDay: 'hlNotGiven',
    ageDays: row ? 'hlNotGiven' : 'loading',
    day: f ? 'noRecord' : pending,
    week: f ? 'noRecord' : pending,
    month: f ? 'noRecord' : pending,
  };
  if (f) {
    if (f.depositorsCapped) gaps.inProfit = 'hlCapped';
    else if (f.inProfit === null) gaps.inProfit = 'noRecord';
    for (const key of ['sinceLaunch', 'maxDrawdown', 'monthDrawdown', 'history'] as const) gaps[key] = 'noRecord';
  } else {
    for (const key of [
      'sinceLaunch',
      'maxDrawdown',
      'monthDrawdown',
      'history',
      'leaderStake',
      'depositors',
      'inProfit',
      'feeBps',
    ] as const)
      gaps[key] = pending;
  }
  // The verdict from what is read: the stats file lists open vaults only (`isClosed` false for a row); `allowDeposits`
  // comes with vaultDetails, so until it answers the state is unknown, and a protocol-led vault is refused at once.
  const verdict = depositState({
    kind: 'hyperliquid',
    address: identity.address,
    leader: identity.leader,
    relationship: identity.relationship,
    isClosed: f?.isClosed ?? (row ? false : null),
    allowDeposits: f?.allowDeposits ?? null,
  });
  const base: VaultStats = {
    address: identity.address,
    name: identity.name.trim() || identity.address,
    leader: identity.leader,
    mode: 'hyperliquid',
    relationship: identity.relationship,
    stopped: false,
    depositsClosed: f?.depositsClosed ?? false,
    depositState: verdict.state,
    depositReason: verdict.reason,
    tvl,
    sharePrice: null,
    day: f?.day ?? null,
    week: f?.week ?? null,
    month: f?.month ?? null,
    sinceLaunch: f?.sinceLaunch ?? null,
    maxDrawdown: f?.maxDrawdown ?? null,
    monthDrawdown: f?.monthDrawdown ?? null,
    createdAt,
    ageDays: ageDaysOf(createdAt, now),
    leaderStake: f?.leaderStake ?? null,
    leaderStakeUsd: f ? f.leaderStake * tvl : null,
    depositors: f?.depositors ?? null,
    depositorsCapped: f?.depositorsCapped,
    inProfit: f?.inProfit ?? null,
    medianResult: null,
    feeBps: f?.feeBps ?? null,
    lockupSeconds: hyperliquidLockupSeconds(identity.relationship),
    markets: null,
    exposureCapBps: null,
    history: f?.history ?? [],
    flowDay: null,
    pnlMonth: row?.pnlMonth ?? null,
    mine,
    profile: null,
    gaps,
  };
  return { ...base, votw: votwOf(rankableOf(base)) };
}

/** The identity of a stats-file row. */
export const identityOf = (row: ListedVault): HyperliquidIdentity => ({
  address: row.address,
  name: row.name,
  leader: row.leader,
  relationship: row.tags.includes('protocol') ? 'parent' : 'normal',
});
