import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import { isTestCase } from '@/lib/config/testCases';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { VaultSummary } from '@/lib/hooks/useVaults';
import { avatarSrc, type VaultProfile } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';

import { isEmptyVault } from '../empty';
import {
  DAY,
  dayFlow,
  depositorFigures,
  holderResults,
  pathStats,
  windowDrawdown,
  type GapField,
  type GapReason,
  type LeaderProfile,
  type VaultStats,
} from '../stats';

/**
 * The one place one of our vaults becomes VaultStats: the contract's summary and terms, the event-log history
 * (share price, holders, deposits and withdrawals) and the leader's VaultProfiles text. Definitions per field are on
 * the type in stats.ts.
 */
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
  now,
  marketLabel,
  mine,
}: OurVaultInput): VaultStats {
  const points = history?.points ?? [];
  const strict = v.state.mode === TradingMode.Strict;
  const tvl = v.netAssets !== null ? usdcToNumber(v.netAssets) : 0;
  const price = v.sharePrice !== null ? sharesToNumber(v.sharePrice) : null;
  const empty = isEmptyVault(v.netAssets);
  const path = pathStats(points, now);
  const series = points.map((p) => ({ time: p.time, value: p.sharePrice }));
  const supply = sharesToNumber(v.state.totalSupply);
  const leaderShares = history?.depositors.find((d) => sameAddress(d.account, v.state.leader));
  const stake = leaderShares && supply > 0 ? sharesToNumber(leaderShares.shares) / supply : history ? 0 : null;
  const results =
    history && price !== null ? holderResults(history.holderEvents, price, v.state.leader, feeHolders) : null;
  const figures = results ? depositorFigures(results) : null;
  const recordGap: GapReason = history ? 'noRecord' : 'loading';
  const gaps: Partial<Record<GapField, GapReason>> = {
    month: recordGap,
    sinceLaunch: recordGap,
    maxDrawdown: recordGap,
    monthDrawdown: recordGap,
    ageDays: recordGap,
    history: recordGap,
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
    month: empty ? null : path.month,
    sinceLaunch: empty ? null : path.sinceLaunch,
    maxDrawdown: empty ? null : path.maxDrawdown,
    monthDrawdown: empty ? null : windowDrawdown(series, 30 * DAY),
    createdAt: path.createdAt,
    ageDays: path.ageDays,
    leaderStake: stake,
    leaderStakeUsd: stake !== null ? stake * tvl : null,
    depositors: results ? results.length : null,
    inProfit: figures?.inProfit ?? null,
    medianResult: figures?.median ?? null,
    feeBps: terms.feeBps ?? null,
    lockupSeconds: terms.lockupSeconds ?? null,
    markets: strict && terms.markets ? terms.markets.map(marketLabel) : null,
    exposureCapBps: strict && terms.exposureCapBps !== undefined ? terms.exposureCapBps : null,
    history: series,
    flowDay: history ? dayFlow(history.activity, now) : null,
    mine,
    profile: profileOf(profile),
    testCase: isTestCase(v.address),
    gaps,
  };
}

/** The wallet's result in one of our vaults, from its history (null when not loaded or not a holder). */
export function ourHolding(history: VaultHistory | undefined, price: number | null, user: Address) {
  if (!history || price === null) return null;
  return holderResults(history.holderEvents, price, '').find((r) => sameAddress(r.account, user)) ?? null;
}
