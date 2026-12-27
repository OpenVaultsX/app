'use client';

import { useCallback, useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { SMALL_TVL_USD } from '@/lib/config/constants';
import { chain } from '@/lib/config/network';
import { openVaultAbi, vaultProfilesAbi } from '@/lib/contracts';
import { useAccountPortfolios } from '@/lib/hooks/useAccountPortfolio';
import { useHyperliquidVaultFacts } from '@/lib/hooks/useHyperliquidVaultFacts';
import { useListedVaults } from '@/lib/hooks/useListedVaults';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { vaultProfilesAddress } from '@/lib/hooks/useVaultProfile';
import { marketLabel } from '@/lib/types/market';
import type { VaultProfile } from '@/lib/types/profile';
import { sameAddress } from '@/lib/utils/address';
import { hyperliquidStats, identityOf, type DetailsState } from '@/lib/vaults/adapters/hyperliquid';
import { ourHolding, ourVaultStats } from '@/lib/vaults/adapters/ours';
import { depositsWithin, type VaultStats } from '@/lib/vaults/stats';

/** Per-vault terms read beside the list's summary, in this order. */
const TERMS = ['performanceFeeBps', 'lockupSeconds', 'maxExposureBps', 'lists'] as const;
/** Hyperliquid vaults shown in Discover: the largest ones (their list runs to thousands). Vaults the wallet saved or
 *  has money in are added whatever their size, so the sidebar, compare and portfolio always find them. */
const HYPERLIQUID_SHOWN = 40;

/**
 * Every vault's statistics in the VaultStats shape: the one place the app gets them from. Each source goes through
 * its adapter (lib/vaults/adapters/ours.ts: on-chain reads and event logs; lib/vaults/adapters/hyperliquid.ts:
 * Hyperliquid's stats file and vaultDetails). Swap the reads for an indexer later; the pages keep reading VaultStats.
 */
export function useVaultStats() {
  const listed = useListedVaults();
  const now = useNow(30_000);
  const markets = useMarkets();
  const [saved] = useSavedVaults();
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
  // Each of our vaults' HyperCore `portfolio` (one info request a minute per vault): the PnL index their returns are
  // ranked on, the same definition as Hyperliquid's vaults (adapters/ours.ts).
  const portfolios = useAccountPortfolios(ours.map((v) => v.address));
  const mine = listed.mine;
  const hyperliquid = useMemo(() => {
    const all = listed.hyperliquid.data ?? [];
    const top = all
      .filter((v) => v.tvl >= SMALL_TVL_USD)
      .sort((a, b) => b.tvl - a.tvl)
      .slice(0, HYPERLIQUID_SHOWN);
    const wanted = new Set([...saved, ...(mine?.keys() ?? [])]);
    const extra = all.filter((v) => wanted.has(v.address.toLowerCase()) && !top.includes(v));
    return [...top, ...extra];
  }, [listed.hyperliquid.data, saved, mine]);
  const facts = useHyperliquidVaultFacts(hyperliquid.map((v) => v.address));

  const stats = useMemo<VaultStats[]>(() => {
    const label = (asset: number) => marketLabel(markets.data, asset);
    const ourStats = ours.map((v, i): VaultStats => {
      const read = <T>(k: number) => {
        const r = terms.data?.[i * TERMS.length + k];
        return r?.status === 'success' ? (r.result as T) : undefined;
      };
      const fee = read<number>(0);
      const lockup = read<number>(1);
      const cap = read<number>(2);
      const rawProfile = profiles.data?.[i];
      return ourVaultStats({
        vault: v,
        history: listed.histories[i]?.data,
        terms: {
          feeBps: fee === undefined ? undefined : Number(fee),
          lockupSeconds: lockup === undefined ? undefined : Number(lockup),
          exposureCapBps: cap === undefined ? undefined : Number(cap),
          markets: read<readonly [readonly number[], ...unknown[]]>(3)?.[0],
        },
        profile: rawProfile?.status === 'success' ? (rawProfile.result as VaultProfile) : undefined,
        portfolio: portfolios[i],
        now,
        marketLabel: label,
        mine: mine?.get(v.address.toLowerCase()),
      });
    });
    const hlStats = hyperliquid.map((v, i): VaultStats => {
      const figures = facts.facts[i];
      const details: DetailsState = figures
        ? { status: 'ready', figures }
        : { status: facts.failed[i] ? 'error' : 'loading' };
      return hyperliquidStats(identityOf(v), v, details, now, mine?.get(v.address.toLowerCase()));
    });
    return [...ourStats, ...hlStats];
  }, [
    ours,
    listed.histories,
    mine,
    terms.data,
    profiles.data,
    portfolios,
    hyperliquid,
    facts.facts,
    facts.failed,
    markets.data,
    now,
  ]);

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
          const result = i >= 0 ? ourHolding(listed.histories[i]?.data, v.sharePrice, user) : null;
          return { vault: v, value: v.mine ?? 0, result };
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
