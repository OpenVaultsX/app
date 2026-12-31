'use client';

import { useCallback, useMemo } from 'react';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain, isLocal, usdcAddress } from '@/lib/config/network';
import { erc20Abi, openVaultAbi } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { gasHypeOf, gasState } from '@/lib/vaults/leader';
import { payoutCash } from '@/lib/vaults/quotes';
import { payState, type PayState } from '@/lib/vaults/unpaid';

/**
 * What the vault's unpaid withdrawals wait for, from reads the pages make anyway: the vault's free USDC on HyperEVM
 * (balance less what is held for refused payments), its exit price (`quotePrices`, what the queue is paid at less each
 * record's charge), the HYPE on its HyperCore account (useCoreAccount,
 * one cache entry per vault; none on the devnet, whose simulator keeps no gas) and the connected wallet's HYPE, which
 * decides whether it can send the top-up. `enabled` false leaves the chain alone.
 */
export function usePayState(vault: Address, enabled = true) {
  const read = { query: { enabled, refetchInterval: 5_000 }, chainId: chain.id } as const;
  const balance = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [vault],
    ...read,
  });
  const unclaimed = useReadContract({ address: vault, abi: openVaultAbi, functionName: 'totalUnclaimed', ...read });
  const quotes = useReadContract({ address: vault, abi: openVaultAbi, functionName: 'quotePrices', ...read });
  const core = useCoreAccount(enabled ? vault : undefined);
  const wallet = useHyperEvmBalances();

  const hype = isLocal ? null : gasHypeOf(core.data?.spot);
  const gas = useMemo(() => gasState(hype), [hype]);
  const cash = payoutCash(balance.data ?? 0n, unclaimed.data ?? 0n);
  const pOut = quotes.data?.[1];
  /** The state of `row`, given what it and every record before it need (quotes.needThrough at `pOut`). */
  const stateOf = useCallback(
    (row: { paid: boolean }, needThrough: bigint): PayState | null =>
      pOut === undefined ? null : payState({ paid: row.paid, needThrough, cash, gas }),
    [pOut, cash, gas],
  );

  return { gas, cash, pOut, walletHype: wallet.hype, stateOf };
}
