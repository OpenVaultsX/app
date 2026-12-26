'use client';

import { useCallback, useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { SMALL_TVL_USD } from '@/lib/config/constants';
import { chain, feeHolders } from '@/lib/config/network';
import { isTestCase } from '@/lib/config/testCases';
import { openVaultAbi, vaultProfilesAbi } from '@/lib/contracts';
import { useHyperliquidVaultFacts } from '@/lib/hooks/useHyperliquidVaultFacts';
import { useListedVaults } from '@/lib/hooks/useListedVaults';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { vaultProfilesAddress } from '@/lib/hooks/useVaultProfile';
import { marketLabel } from '@/lib/types/market';
import { avatarSrc, type VaultProfile } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { usdcToNumber, sharesToNumber } from '@/lib/utils/format';
import { MONTH_DAYS } from '@/lib/vaults/discover';
import { isEmptyVault } from '@/lib/vaults/empty';
import { monthValues } from '@/lib/vaults/listing';
import {
  DAY,
  dayFlow,
  depositorFigures,
  depositsWithin,
  holderResults,
  pathStats,
  type LeaderProfile,
  type VaultStats,
} from '@/lib/vaults/stats';

/** Per-vault terms read beside the list's summary, in this order. */
const TERMS = ['performanceFeeBps', 'lockupSeconds', 'maxExposureBps', 'lists'] as const;
/** Hyperliquid vaults shown in the app: the largest ones (their list runs to thousands). */
const HYPERLIQUID_SHOWN = 40;
/** Of those, how many get the leader's share and fee (one rate-limited vaultDetails call each). */
const HYPERLIQUID_FACTS = 12;

/**
 * Every vault's statistics in the VaultStats shape: the one place the app gets them from. Today: our vaults from
 * on-chain reads and their event logs (useListedVaults, useVaultHistory), Hyperliquid's from its public stats file
 * and vaultDetails. Swap the body for an indexer later; the pages keep reading VaultStats.
 */
export function useVaultStats() {
  const listed = useListedVaults();
  const now = useNow(30_000);
  const markets = useMarkets();
  const ours = listed.ours.vaults;
  const terms = useReadContracts({
    contracts: ours.flatMap((v) =>
      TERMS.map((functionName) => ({ address: v.address, abi: openVaultAbi, functionName })),
    ),
    query: { enabled: ours.length > 0, staleTime: 60_000 },
  });
  // The leader's showcase text for every vault, one multicall (VaultProfiles; absent on deployments without it).
  const profiles = useReadContracts({
    contracts: ours.map((v) => ({
      address: vaultProfilesAddress,
      abi: vaultProfilesAbi,
      functionName: 'profile' as const,
      args: [v.address] as const,
      chainId: chain.id,
    })),
    query: { enabled: Boolean(vaultProfilesAddress) && ours.length > 0, staleTime: 120_000 },
  });
  const hyperliquid = useMemo(
    () =>
      (listed.hyperliquid.data ?? [])
        .filter((v) => v.tvl >= SMALL_TVL_USD)
        .sort((a, b) => b.tvl - a.tvl)
        .slice(0, HYPERLIQUID_SHOWN),
    [listed.hyperliquid.data],
  );
  const facts = useHyperliquidVaultFacts(hyperliquid.slice(0, HYPERLIQUID_FACTS).map((v) => v.address));

  const stats = useMemo<VaultStats[]>(() => {
    const label = (asset: number) => marketLabel(markets.data, asset);
    const mine = listed.mine;
    const ourStats = ours.map((v, i): VaultStats => {
      const history = listed.histories[i]?.data;
      const points = history?.points ?? [];
      const read = <T>(k: number) => {
        const r = terms.data?.[i * TERMS.length + k];
        return r?.status === 'success' ? (r.result as T) : undefined;
      };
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
      const lists = read<readonly [readonly number[], ...unknown[]]>(3);
      const fee = read<number>(0);
      const lockup = read<number>(1);
      const cap = read<number>(2);
      const rawProfile = profiles.data?.[i];
      const written = rawProfile?.status === 'success' ? (rawProfile.result as VaultProfile) : undefined;
      const profile: LeaderProfile | null =
        written && written.name !== ''
          ? {
              name: written.name,
              headline: written.headline,
              pitch: written.pitch,
              avatar: avatarSrc(written.avatar),
              accent: Number(written.accent),
            }
          : null;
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
        createdAt: path.createdAt,
        ageDays: path.ageDays,
        leaderStake: stake,
        leaderStakeUsd: stake !== null ? stake * tvl : null,
        depositors: results ? results.length : null,
        inProfit: figures?.inProfit ?? null,
        medianResult: figures?.median ?? null,
        feeBps: fee === undefined ? null : Number(fee),
        lockupSeconds: lockup === undefined ? null : Number(lockup),
        markets: strict && lists ? lists[0].map(label) : null,
        exposureCapBps: strict && cap !== undefined ? Number(cap) : null,
        history: points.map((p) => ({ time: p.time, value: p.sharePrice })),
        flowDay: history ? dayFlow(history.activity, now) : null,
        mine: mine?.get(v.address.toLowerCase()),
        profile,
        testCase: isTestCase(v.address),
      };
    });
    const hlStats = hyperliquid.map((v, i): VaultStats => {
      const f = i < HYPERLIQUID_FACTS ? facts.facts[i] : undefined;
      const ageDays = v.createdAt ? Math.max(0, Math.floor((now - v.createdAt) / DAY)) : null;
      return {
        address: v.address,
        name: v.name,
        leader: v.leader,
        mode: 'hyperliquid',
        stopped: false,
        depositsClosed: false,
        tvl: v.tvl,
        sharePrice: null,
        month: v.month,
        sinceLaunch: null,
        // The stats file gives a month of PnL only: its drawdown is the month's, not the whole record's.
        maxDrawdown: v.drawdown ?? null,
        createdAt: v.createdAt,
        ageDays,
        leaderStake: f ? f.leaderShare : null,
        leaderStakeUsd: f ? f.leaderShare * v.tvl : null,
        depositors: f ? f.followers : null,
        depositorsCapped: f?.followersCapped,
        feeBps: f ? Math.round(f.leaderFee * 10_000) : null,
        lockupSeconds: null,
        markets: null,
        exposureCapBps: null,
        history: hyperliquidPath(v.spark, v.tvl, now),
        flowDay: null,
        mine: mine?.get(v.address.toLowerCase()),
        profile: null,
      };
    });
    return [...ourStats, ...hlStats];
  }, [ours, listed.histories, listed.mine, terms.data, profiles.data, hyperliquid, facts.facts, markets.data, now]);

  /** Platform figures from the same reads: value held, deposits in the last hour, vaults running. */
  const pulse = useMemo(() => {
    const live = stats.filter((v) => v.mode !== 'hyperliquid' && !v.stopped);
    return {
      tvl: live.reduce((sum, v) => sum + v.tvl, 0),
      depositsHour: depositsWithin(
        listed.histories.map((h) => h.data?.activity ?? []),
        now,
        3600,
      ),
      live: live.length,
      loaded: !listed.ours.isLoading,
    };
  }, [stats, listed.histories, listed.ours.isLoading, now]);

  /** The wallet's holdings: each vault it has money in, with what it put in, took out and made (our vaults, from
   *  the event log; Hyperliquid vaults: the value only). */
  const holdings = useCallback(
    (user: Address) =>
      stats
        .filter((v) => (v.mine ?? 0) > 0)
        .map((v) => {
          const i = ours.findIndex((o) => o.address === v.address);
          const history = i >= 0 ? listed.histories[i]?.data : undefined;
          const me =
            history && v.sharePrice !== null
              ? holderResults(history.holderEvents, v.sharePrice, '').find((r) => sameAddress(r.account, user))
              : undefined;
          return { vault: v, value: v.mine ?? 0, result: me ?? null };
        })
        .sort((a, b) => b.value - a.value),
    [stats, ours, listed.histories],
  );

  return {
    stats,
    pulse,
    holdings,
    isLoading: listed.ours.isLoading || listed.histories.some((h) => h.isLoading),
    isDeployed: listed.ours.isDeployed,
    byAddress: (address: Address) => stats.find((v) => sameAddress(v.address, address)),
  };
}

/**
 * A Hyperliquid vault's month as a share-price-like path starting at 1: its value through the month (`monthValues`),
 * the evenly spaced points spread over the MONTH_DAYS ending `now`.
 */
function hyperliquidPath(pnl: readonly number[], tvl: number, now: number): VaultStats['history'] {
  const values = monthValues(pnl, tvl);
  const start = values[0] ?? 0;
  if (values.length < 2 || start <= 0) return [];
  const step = (MONTH_DAYS * DAY) / (values.length - 1);
  return values.map((value, k) => ({
    time: Math.round(now - (values.length - 1 - k) * step),
    value: value / start,
  }));
}
