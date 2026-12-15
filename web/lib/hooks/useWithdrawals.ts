'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';

export type WithdrawalRow = {
  id: bigint;
  owner: Address;
  requestedAt: number;
  paid: boolean;
  shares: bigint;
  assets: bigint;
  /** USDC owed to this and every earlier withdrawal (payouts go in this order). */
  cumAssets: bigint;
  /** Closing round: 0 = nothing to close for it. */
  round: number;
  roundAt: number;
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
            assets: w.assets,
            cumAssets: w.cumAssets,
            round: Number(w.round),
            roundAt: Number(w.roundAt),
          },
        ];
      }),
    [reads.data, ids],
  );
}
