'use client';

import { useEffect, useRef } from 'react';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain, usdcAddress } from '@/lib/config/network';
import { erc20Abi, openVaultAbi } from '@/lib/contracts';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawals, type WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import { payoutCash, withdrawalStage } from '@/lib/vaults/quotes';

export type PayoutState = {
  /** The wallet's oldest unpaid withdrawal (its amount is fixed), where it stands, and when the page asks again. */
  withdrawal: WithdrawalRow | null;
  stage: 'ready' | 'coming' | 'closing' | null;
  retryAt: number;
  pending: boolean;
  error: string | null;
  /** The one call that moves it on: pays it, or brings its USDC from HyperCore and closes what is missing. */
  finish: () => void;
};

/**
 * Finishes the connected wallet's withdrawal without a server. A withdrawal is paid in its own transaction when
 * HyperEVM holds the USDC; otherwise its USDC arrives from HyperCore a block or two later, and the page asks the
 * wallet once for the call that pays it, unless another transaction in the vault paid it first.
 */
export function useAutoPayout(vault: Address, details: VaultDetails | null, user: Address | undefined): PayoutState {
  const actions = useVaultActions(vault);
  const openMarkets = useOpenMarkets(vault);
  const withdrawals = useWithdrawals(vault, details?.state.nextWithdrawalId);
  const now = useNow(2_000);
  const asked = useRef(new Map<string, number>());

  const balance = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [vault],
    chainId: chain.id,
    query: { refetchInterval: 3_000, enabled: Boolean(user) },
  });
  const unclaimed = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'totalUnclaimed',
    chainId: chain.id,
    query: { refetchInterval: 3_000, enabled: Boolean(user) },
  });
  const cumPaid = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'cumPaid',
    chainId: chain.id,
    query: { refetchInterval: 3_000, enabled: Boolean(user) },
  });

  const isMine = (owner: Address) => owner.toLowerCase() === user?.toLowerCase();
  const withdrawal = [...withdrawals].reverse().find((row) => !row.paid && isMine(row.owner)) ?? null;

  // USDC on HyperEVM that can pay withdrawals, as the contract counts it.
  const cash = payoutCash(balance.data ?? 0n, unclaimed.data ?? 0n);
  const owedThrough = withdrawal && cumPaid.data !== undefined ? withdrawal.cumAssets - cumPaid.data : null;
  const lastAsk = withdrawal ? (asked.current.get(`${withdrawal.id}:last`) ?? 0) : 0;
  const { stage, key, retryAt } = withdrawal
    ? withdrawalStage({ withdrawal, now, cash, owedThrough, lastAsk })
    : { stage: null, key: '', retryAt: 0 };

  const finish = () => {
    if (!withdrawal) return;
    asked.current.set(`${withdrawal.id}:last`, now);
    void actions.processWithdrawal(withdrawal.id, openMarkets);
  };

  useEffect(() => {
    if (!key || actions.pending) return;
    // Each due call is asked for once; if the user declines, the button stays.
    if (asked.current.has(key)) return;
    asked.current.set(key, now);
    finish();
  }, [key, actions.pending]);

  return { withdrawal, stage, retryAt, pending: actions.pending, error: actions.error, finish };
}
