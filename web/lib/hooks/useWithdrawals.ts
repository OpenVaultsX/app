'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';

/** One withdrawal as the contract keeps it (OpenVault.withdrawal), plus its id. A fixed claim: nothing about it
 *  changes once made, except `paid`. */
export type WithdrawalRow = {
  id: bigint;
  owner: Address;
  /** Unix seconds. */
  requestedAt: number;
  /** Every share paid (and burned). */
  paid: boolean;
  /** Shares locked for it, the shares paid so far, and what those were paid (USDC). */
  shares: bigint;
  paidShares: bigint;
  paidAssets: bigint;
  /** Shares still waiting. */
  unpaid: bigint;
  /** The closing charge per share fixed at the request (USDC per share, 18 decimals), off the exit price when paid. */
  charge: bigint;
};

/** How many of the most recent withdrawals the UI scans for unpaid ones. */
const WINDOW = 50n;

/** The most recent withdrawals of a vault (newest first). Unpaid ones can be moved forward by anyone. */
export function useWithdrawals(vault: Address, nextWithdrawalId: bigint | undefined) {
  const ids = useMemo(() => {
    if (!nextWithdrawalId) return [];
    const from = nextWithdrawalId > WINDOW ? nextWithdrawalId - WINDOW : 0n;
    const list: bigint[] = [];
    for (let id = nextWithdrawalId - 1n; id >= from; id--) list.push(id);
    return list;
  }, [nextWithdrawalId]);

  const reads = useReadContracts({
    contracts: ids.map(
      (id) => ({ address: vault, abi: openVaultAbi, functionName: 'withdrawal', args: [id] }) as const,
    ),
    query: { enabled: ids.length > 0, refetchInterval: 5_000 },
  });

  return useMemo<WithdrawalRow[]>(
    () =>
      (reads.data ?? []).flatMap((read, i) => {
        if (read.status !== 'success') return [];
        const w = read.result;
        return [
          {
            id: ids[i],
            owner: w.owner,
            requestedAt: Number(w.requestedAt),
            paid: w.shares !== 0n && w.paidShares === w.shares,
            shares: w.shares,
            paidShares: w.paidShares,
            paidAssets: w.paidAssets,
            unpaid: w.shares - w.paidShares,
            charge: w.charge,
          },
        ];
      }),
    [reads.data, ids],
  );
}
