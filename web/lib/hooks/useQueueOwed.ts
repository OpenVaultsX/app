'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';

/**
 * Whether the vault's withdrawal queue is owed USDC that is still on HyperCore (`queueNeed` beyond `idleAssets`, the
 * contract's own `_cash`). While it is, the contract lets the leader and the trading key only reduce: opening orders,
 * `moveUsdc` and `moveDexUsdc` revert `QueueOwed` (review 21). `enabled` false leaves the chain alone.
 */
export function useQueueOwed(vault: Address, enabled = true): boolean {
  const read = { query: { enabled, refetchInterval: 5_000 }, chainId: chain.id } as const;
  const need = useReadContract({ address: vault, abi: OpenVault.queueNeed, functionName: 'queueNeed', ...read });
  const idle = useReadContract({ address: vault, abi: OpenVault.idleAssets, functionName: 'idleAssets', ...read });
  return need.data !== undefined && idle.data !== undefined && need.data > idle.data;
}
