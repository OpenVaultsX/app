'use client';

import { useMemo } from 'react';
import { zeroAddress, type Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { factories } from '@/lib/config/network';
import { fromQuery, mergeStates, type SourceState } from '@/lib/sync/status';
import { depositCap, MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { OpenVault, VaultFactory } from '@/lib/contracts';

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
  lockedShares: bigint;
  idleAssets: bigint;
  nextWithdrawalId: bigint;
  /** Deposited USDC whose shares are not minted yet (kept apart on HyperEVM, not in the NAV). */
  /** When the emergency stop started (0: running). */
  emergencyAt: bigint;
};

export type VaultSummary = {
  address: Address;
  /** The VaultFactory that created it (lib/config/network `factories`). */
  factory: Address;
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
/** Reads per vault for the deposit gate: the leader's balance, the minimum share, the leader's queued shares. */
const STAKE_READS = 3;

/** All vaults created by every factory the site reads (the current platform's first, each list newest first), with
 *  their on-chain summary. `enabled` false (the indexer is answering the lists) issues no read; what was read before
 *  stays. */
export function useVaultList(enabled = true) {
  const addresses = useReadContracts({
    contracts: factories.map((f) => ({
      address: f.address,
      abi: VaultFactory.vaults,
      functionName: 'vaults' as const,
    })),
    query: { enabled: enabled && factories.length > 0 },
  });

  const entries = useMemo(
    () =>
      factories.flatMap((f, i) => {
        const read = addresses.data?.[i];
        if (read?.status !== 'success') return [];
        return [...(read.result as readonly Address[])].reverse().map((address) => ({ address, factory: f.address }));
      }),
    [addresses.data],
  );
  const list = useMemo(() => entries.map((e) => e.address), [entries]);
  const reads = useReadContracts({
    contracts: list.flatMap((address) => [
      { address, abi: OpenVault.name, functionName: 'name' } as const,
      { address, abi: OpenVault.state, functionName: 'state' } as const,
      { address, abi: OpenVault.netAssets, functionName: 'netAssets' } as const,
      { address, abi: OpenVault.sharePrice, functionName: 'sharePrice' } as const,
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
      { address, abi: OpenVault.balanceOf, functionName: 'balanceOf', args: [leaders[i] ?? zeroAddress] } as const,
      { address, abi: OpenVault.minLeaderShareBps, functionName: 'minLeaderShareBps' } as const,
      // The leader's shares in the withdrawal queue (fails on a vault of an earlier implementation: none).
      { address, abi: OpenVault.locked, functionName: 'locked', args: [leaders[i] ?? zeroAddress] } as const,
    ]),
    query: { enabled: enabled && leaders.some(Boolean), refetchInterval: 15_000 },
  });

  // The leader's own shares: only once the leader is known (before that the read asked for the zero address).
  const leaderShares = (i: number): bigint | null => {
    const read = stakes.data?.[STAKE_READS * i];
    return leaders[i] && read?.status === 'success' ? (read.result as bigint) : null;
  };

  const closed = (i: number, state: VaultStateResult, price: bigint | undefined) => {
    if (state.emergency) return true;
    const leaderShares = stakes.data?.[STAKE_READS * i]?.result as bigint | undefined;
    const minShare = stakes.data?.[STAKE_READS * i + 1]?.result as number | undefined;
    const leaderLocked = stakes.data?.[STAKE_READS * i + 2]?.result as bigint | undefined;
    if (leaderShares === undefined || minShare === undefined) return false;
    const cap = depositCap({
      leaderShares,
      supply: state.totalSupply,
      minShareBps: Number(minShare),
      price: price ?? 0n,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
      isLeader: false,
      leaderLocked: leaderLocked ?? 0n,
      lockedShares: state.lockedShares,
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
          factory: entries[i].factory,
          name: name.status === 'success' ? (name.result as string) : address,
          state: state.result as unknown as VaultStateResult,
          netAssets: netAssets.status === 'success' ? (netAssets.result as bigint) : null,
          sharePrice: sharePrice.status === 'success' ? (sharePrice.result as bigint) : null,
          depositsClosed: closed(i, state.result as unknown as VaultStateResult, sharePrice.result as bigint),
          leaderShares: leaderShares(i),
        },
      ];
    });
  }, [list, entries, reads.data, stakes.data, leaders]);

  // The HyperEVM part of the list for the sync status: the factories' lists, then every vault's summary (empty
  // factories are answered with their lists alone; the leader-stake reads follow the summaries).
  const sync: SourceState | null = !factories.length
    ? null
    : (mergeStates([
        fromQuery(addresses),
        list.length ? fromQuery(reads) : null,
        leaders.some(Boolean) ? fromQuery(stakes) : null,
      ]) ?? null);

  return {
    vaults,
    isLoading: addresses.isLoading || reads.isLoading,
    isDeployed: factories.length > 0,
    error: addresses.error ?? reads.error,
    sync,
  };
}
