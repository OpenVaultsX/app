'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';

/** One withdrawal as the contract keeps it (OpenVault.withdrawal), plus its id. */
export type WithdrawalRow = {
  id: bigint;
  owner: Address;
  requestedAt: number;
  paid: boolean;
  /** Its closes' fills are known (or none were needed): `assets` and `shares` are final. A cancelled withdrawal is
   *  resolved with `assets` 0 and `paid` set. */
  resolved: boolean;
  /** Its closing round sent an order, or there was no perp position to close: only then can it stop the vault as
   *  overdue. */
  tried: boolean;
  /** The band of its closes, the withdrawer's choice (bps). */
  maxSlippageBps: number;
  /** Block its closes went out in full (0: none yet, or none needed); resolved `coreCreditBlocks` later. */
  sentBlock: bigint;
  /** Shares burned (after the performance fee); after the resolution the part that stayed burned. */
  shares: bigint;
  /** Exit price it was made at. */
  price: bigint;
  /** USDC owed after the closing charge; after the resolution, for the part that filled. */
  assets: bigint;
  /** USDC owed to this and every earlier withdrawal (payouts go in this order). */
  cumAssets: bigint;
  /** Performance-fee shares the vault holds until the resolution. */
  feeShares: bigint;
  /** It has a closing round (its share of the positions is closeNum / closeDen of each). */
  closes: boolean;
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
            resolved: w.resolved,
            tried: w.tried,
            maxSlippageBps: Number(w.maxSlippageBps),
            sentBlock: w.sentBlock,
            shares: w.shares,
            price: w.price,
            assets: w.assets,
            cumAssets: w.cumAssets,
            feeShares: w.feeShares,
            closes: w.closeDen !== 0n,
          },
        ];
      }),
    [reads.data, ids],
  );
}
