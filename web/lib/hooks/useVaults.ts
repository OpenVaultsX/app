'use client';

import { useMemo } from 'react';
import { zeroAddress, type Address } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { fromQuery, mergeStates, type SourceState } from '@/lib/sync/status';
import { depositCap, MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { openVaultAbi, vaultFactoryAbi } from '@/lib/contracts';

/** Mirrors VaultState in contracts/src/types/VaultTypes.sol. */
export type VaultStateResult = {
  leader: Address;
  mode: number;
  activated: boolean;
  emergency: boolean;
  agent: Address;
  totalSupply: bigint;
  checkpointPrice: bigint;
  checkpointAt: bigint;
  totalOwed: bigint;
  idleAssets: bigint;
  nextWithdrawalId: bigint;
  /** Deposited USDC whose shares are not minted yet (kept apart on HyperEVM, not in the NAV). */
  /** When the emergency stop started (0: running). */
  emergencyAt: bigint;
};

export type VaultSummary = {
  address: Address;
  name: string;
  state: VaultStateResult;
  netAssets: bigint | null;
  sharePrice: bigint | null;
  /** True when the contract would refuse a deposit from anyone but the leader (leader at their minimum share). */
  depositsClosed: boolean;
  /** The leader's shares, read from the contract (`balanceOf(leader)`); null until read. */
  leaderShares: bigint | null;
};

const FIELDS = 4;

/** All vaults created by the factory, newest first, with their on-chain summary. `enabled` false (the indexer is
 *  answering the lists) issues no read; what was read before stays. */
export function useVaultList(enabled = true) {
  const factory = deployment?.factory;
  const addresses = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'vaults',
    query: { enabled: enabled && Boolean(factory) },
  });

  const list = useMemo(() => [...(addresses.data ?? [])].reverse(), [addresses.data]);
  const reads = useReadContracts({
    contracts: list.flatMap((address) => [
      { address, abi: openVaultAbi, functionName: 'name' } as const,
      { address, abi: openVaultAbi, functionName: 'state' } as const,
      { address, abi: openVaultAbi, functionName: 'netAssets' } as const,
      { address, abi: openVaultAbi, functionName: 'sharePrice' } as const,
    ]),
    query: { enabled: enabled && list.length > 0, refetchInterval: 15_000 },
  });
  const leaders = useMemo(
    () =>
      list.map((address, i) => {
        const state = reads.data?.[i * FIELDS + 1];
        return state?.status === 'success' ? (state.result as unknown as VaultStateResult).leader : undefined;
      }),
    [list, reads.data],
  );
  const stakes = useReadContracts({
    contracts: list.flatMap((address, i) => [
      { address, abi: openVaultAbi, functionName: 'balanceOf', args: [leaders[i] ?? zeroAddress] } as const,
      { address, abi: openVaultAbi, functionName: 'minLeaderShareBps' } as const,
    ]),
    query: { enabled: enabled && leaders.some(Boolean), refetchInterval: 15_000 },
  });

  // The leader's own shares: only once the leader is known (before that the read asked for the zero address).
  const leaderShares = (i: number): bigint | null => {
    const read = stakes.data?.[2 * i];
    return leaders[i] && read?.status === 'success' ? (read.result as bigint) : null;
  };

  const closed = (i: number, state: VaultStateResult, price: bigint | undefined) => {
    if (state.emergency) return true;
    const leaderShares = stakes.data?.[2 * i]?.result as bigint | undefined;
    const minShare = stakes.data?.[2 * i + 1]?.result as number | undefined;
    if (leaderShares === undefined || minShare === undefined) return false;
    const cap = depositCap({
      leaderShares,
      supply: state.totalSupply,
      minShareBps: Number(minShare),
      price: price ?? 0n,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
      isLeader: false,
    });
    return cap !== null && cap < MIN_USEFUL_DEPOSIT;
  };

  const vaults = useMemo<VaultSummary[]>(() => {
    if (!reads.data) return [];
    return list.flatMap((address, i) => {
      const [name, state, netAssets, sharePrice] = reads.data.slice(i * FIELDS, i * FIELDS + FIELDS);
      if (state.status !== 'success') return [];
      return [
        {
          address,
          name: name.status === 'success' ? (name.result as string) : address,
          state: state.result as unknown as VaultStateResult,
          netAssets: netAssets.status === 'success' ? (netAssets.result as bigint) : null,
          sharePrice: sharePrice.status === 'success' ? (sharePrice.result as bigint) : null,
          depositsClosed: closed(i, state.result as unknown as VaultStateResult, sharePrice.result as bigint),
          leaderShares: leaderShares(i),
        },
      ];
    });
  }, [list, reads.data, stakes.data, leaders]);

  // The HyperEVM part of the list for the sync status: the factory's list, then every vault's summary (an empty
  // factory is answered with its list alone; the leader-stake reads follow the summaries).
  const sync: SourceState | null = !factory
    ? null
    : (mergeStates([
        fromQuery(addresses),
        list.length ? fromQuery(reads) : null,
        leaders.some(Boolean) ? fromQuery(stakes) : null,
      ]) ?? null);

  return {
    vaults,
    isLoading: addresses.isLoading || reads.isLoading,
    isDeployed: Boolean(factory),
    error: addresses.error ?? reads.error,
    sync,
  };
}
