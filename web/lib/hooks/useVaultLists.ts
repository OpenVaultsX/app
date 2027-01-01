'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import { chain, deployment, isLocal } from '@/lib/config/network';
import { OpenVault, VaultFactory } from '@/lib/contracts';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { dexNames } from '@/lib/vaults/sources/account';

/** Hyperliquid's perp dex list (entry i is dex i; 0, the main dex, is null). Shared by every component, 10 min. */
export function usePerpDexs() {
  return useQuery({
    queryKey: ['perp-dexs'],
    enabled: !isLocal,
    staleTime: 10 * 60_000,
    queryFn: () => getInfoClient().perpDexs(),
  });
}

/**
 * What a vault of ours counts in its NAV (OpenVault.lists()): listed markets, perp dexes (0 = main), tracked spot tokens
 * and Hyperliquid vaults, plus the tracked HIP-3 dexes by name. `ready` once the list is known (or the read failed:
 * then only the main dex), so account reads wait for it instead of reading twice.
 */
export function useVaultLists(vault: Address | undefined) {
  const lists = useReadContract({
    address: vault,
    abi: OpenVault.lists,
    functionName: 'lists',
    chainId: chain.id,
    query: { enabled: Boolean(vault), staleTime: 30_000, refetchInterval: 60_000 },
  });
  const perpDexs = usePerpDexs();
  const tracked = useMemo(() => (lists.data?.[1] ?? []).map(Number), [lists.data]);
  const names = useMemo(() => dexNames(tracked, perpDexs.data), [tracked, perpDexs.data]);
  const spots = useMemo(
    () =>
      (lists.data?.[2] ?? []).map((s) => ({
        token: Number(s.token),
        spotIndex: Number(s.spotIndex),
        /** The perp whose oracle values the token (TrackedSpot.oracle is the perp index + 1). */
        oraclePerp: Number(s.oracle) - 1,
      })),
    [lists.data],
  );
  const ready = !vault || isLocal || ((lists.isSuccess || lists.isError) && (perpDexs.isSuccess || perpDexs.isError));
  return { trackedDexes: tracked, dexNames: names, trackedSpots: spots, ready, refetch: lists.refetch };
}

/**
 * The platform's allowlists (VaultFactory): HIP-3 dexes currently allowed (`hip3Dex`), and spot pairs with a perp
 * oracle (`spotOracle` > 0) together with the block each was set (`spotMarketSetAt`: an API vault may track a pair
 * only if it was set before the vault's `createdBlock`, OpenVaultOps.trackSpot).
 */
export function usePlatformMarkets() {
  const factory = deployment?.factory;
  const hip3List = useReadContract({
    address: factory,
    abi: VaultFactory.hip3Dexes,
    functionName: 'hip3Dexes',
    query: { enabled: Boolean(factory), staleTime: 5 * 60_000 },
  });
  const hip3Flags = useReadContracts({
    contracts: (hip3List.data ?? []).map((dex) => ({
      address: factory,
      abi: VaultFactory.hip3Dex,
      functionName: 'hip3Dex' as const,
      args: [dex] as const,
    })),
    query: { enabled: Boolean(hip3List.data?.length), staleTime: 5 * 60_000 },
  });
  const spotList = useReadContract({
    address: factory,
    abi: VaultFactory.spotMarkets,
    functionName: 'spotMarkets',
    query: { enabled: Boolean(factory), staleTime: 5 * 60_000 },
  });
  const spotReads = useReadContracts({
    contracts: (spotList.data ?? []).flatMap((spotIndex) => [
      {
        address: factory,
        abi: VaultFactory.spotOracle,
        functionName: 'spotOracle' as const,
        args: [spotIndex] as const,
      },
      {
        address: factory,
        abi: VaultFactory.spotMarketSetAt,
        functionName: 'spotMarketSetAt' as const,
        args: [spotIndex] as const,
      },
    ]),
    query: { enabled: Boolean(spotList.data?.length), staleTime: 5 * 60_000 },
  });
  const dexes = useMemo(
    () => (hip3List.data ?? []).filter((_, i) => hip3Flags.data?.[i]?.result === true).map(Number),
    [hip3List.data, hip3Flags.data],
  );
  const spots = useMemo(
    () =>
      (spotList.data ?? []).flatMap((spotIndex, i) => {
        const oracle = Number(spotReads.data?.[2 * i]?.result ?? 0);
        const setAt = spotReads.data?.[2 * i + 1]?.result;
        return oracle > 0 ? [{ spotIndex: Number(spotIndex), setAt: typeof setAt === 'bigint' ? setAt : null }] : [];
      }),
    [spotList.data, spotReads.data],
  );
  return { dexes, spots };
}
