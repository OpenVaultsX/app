'use client';

import { useMemo } from 'react';
import { zeroAddress, type Address } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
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
};

const FIELDS = 4;

/** All vaults created by the factory, newest first, with their on-chain summary. */
export function useVaultList() {
  const factory = deployment?.factory;
  const addresses = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'vaults',
    query: { enabled: Boolean(factory) },
  });

  const list = useMemo(() => [...(addresses.data ?? [])].reverse(), [addresses.data]);
  const reads = useReadContracts({
    contracts: list.flatMap((address) => [
      { address, abi: openVaultAbi, functionName: 'name' } as const,
      { address, abi: openVaultAbi, functionName: 'state' } as const,
      { address, abi: openVaultAbi, functionName: 'netAssets' } as const,
      { address, abi: openVaultAbi, functionName: 'sharePrice' } as const,
    ]),
    query: { enabled: list.length > 0, refetchInterval: 15_000 },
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
    query: { enabled: leaders.some(Boolean), refetchInterval: 15_000 },
  });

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
      platformEntryFeeBps: 0,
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
        },
      ];
    });
  }, [list, reads.data, stakes.data]);

  return {
    vaults,
    isLoading: addresses.isLoading || reads.isLoading,
    isDeployed: Boolean(factory),
    error: addresses.error ?? reads.error,
  };
}
