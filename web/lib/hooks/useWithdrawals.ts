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
  requestedAt: number;
  paid: boolean;
  /** Shares burned (after the performance fee). */
  shares: bigint;
  /** Exit price it was made at. */
  price: bigint;
  /** USDC owed after the closing charge; once paid, what it was paid: the lower of that and the shares at the share
   *  price when paid, less the same charge (after a stop: what is still owed once the first unpaid one took what
   *  there was). */
  assets: bigint;
  /** The fixed closing charge taken at the request, taken again from the shares at the payment's price. */
  charge: bigint;
  /** USDC owed to this and every earlier withdrawal (payouts go in this order). */
  cumAssets: bigint;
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
            paid: w.paid,
            shares: w.shares,
            price: w.price,
            assets: w.assets,
            charge: w.charge,
            cumAssets: w.cumAssets,
          },
        ];
      }),
    [reads.data, ids],
  );
}
