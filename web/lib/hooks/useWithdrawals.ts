'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { OpenVault } from '@/lib/contracts';

/** One withdrawal as the contract keeps it (OpenVault.withdrawal), plus its id: shares locked in the queue, paid in
 *  parts at the price of each payment until none is left. */
export type WithdrawalRow = {
  id: bigint;
  owner: Address;
  /** Unix seconds, and the block of the request (a part paid once a closing round went out in it or later pays the
   *  round fee). */
  requestedAt: number;
  requestedBlock: bigint;
  /** Every share paid (and burned). */
  paid: boolean;
  /** Shares locked for it, the shares paid so far, and what those were paid (USDC). */
  shares: bigint;
  paidShares: bigint;
  paidAssets: bigint;
  /** Shares still waiting. */
  unpaid: bigint;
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
      (id) => ({ address: vault, abi: OpenVault.withdrawal, functionName: 'withdrawal', args: [id] }) as const,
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
            requestedBlock: BigInt(w.requestedBlock),
            paid: w.shares !== 0n && w.paidShares === w.shares,
            shares: w.shares,
            paidShares: w.paidShares,
            paidAssets: w.paidAssets,
            unpaid: w.shares - w.paidShares,
          },
        ];
      }),
    [reads.data, ids],
  );
}
