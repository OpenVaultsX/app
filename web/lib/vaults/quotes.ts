import type { VaultDetails } from '@/lib/hooks/useVault';
import type { WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import type { CoreAccountView } from '@/lib/types/core';
import { TradingMode } from '@/lib/types/vault';

import { CLOSE_RETRY_S, depositCap, withdrawQuote } from './math';

/**
 * What the vault page derives from on-chain reads, as plain functions: the page and the parity tests against the
 * contracts (scripts/parity) run exactly this code.
 */

/** A HyperCore USD amount the page holds as a number, back in USDC units. */
const toUsdc = (usd: number) => BigInt(Math.round(usd * 1e6));

/** Free USDC on HyperCore: withdrawable perp margin plus spot USDC. */
export function freeOnCore(core: CoreAccountView | undefined): bigint {
  return toUsdc((core?.withdrawable ?? 0) + (core?.spot.find((b) => b.coin === 'USDC')?.total ?? 0));
}

/** What a withdrawal of `shares` pays at the live price, with the inputs the contract will use at settlement. */
export function withdrawQuoteFor(input: {
  shares: bigint;
  /** The withdrawer's average entry price (OpenVault.entryPrice) and whether they are the leader. */
  entryPrice: bigint;
  isLeader: boolean;
  /** All the withdrawer's shares now (the 10% rule is against their own position). */
  heldShares: bigint;
  details: VaultDetails;
  core: CoreAccountView | undefined;
  unclosedOut: bigint;
  unclosedSince: number;
  now: number;
}) {
  const { details } = input;
  return withdrawQuote({
    shares: input.shares,
    price: details.sharePrice ?? 0n,
    entryPrice: input.entryPrice,
    isLeader: input.isLeader,
    heldShares: input.heldShares,
    strict: details.state.mode === TradingMode.Strict,
    performanceFeeBps: details.performanceFeeBps,
    closeFeeBps: details.closeFeeBps,
    closeSlippageBps: details.closeSlippageBps,
    supply: details.state.totalSupply,
    idle: details.state.idleAssets,
    freeOnCore: freeOnCore(input.core),
    exposure: toUsdc(input.core?.exposure ?? 0),
    unclosedOut: input.unclosedOut,
    unclosedSince: input.unclosedSince,
    now: input.now,
  });
}

/** Most USDC `isLeader` (or anyone else) can deposit now, null when unlimited. */
export function depositCapFor(details: VaultDetails, leaderShares: bigint, isLeader: boolean) {
  return depositCap({
    leaderShares,
    supply: details.state.totalSupply,
    minShareBps: details.minLeaderShareBps,
    price: details.sharePrice ?? 0n,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeeBps: details.platformEntryFeeBps,
    isLeader,
  });
}

/** USDC on HyperEVM that can pay withdrawals: payouts held for owners the USDC contract refused are kept apart
 *  (OpenVault._cash). */
export function payoutCash(vaultUsdc: bigint, totalUnclaimed: bigint): bigint {
  return vaultUsdc > totalUnclaimed ? vaultUsdc - totalUnclaimed : 0n;
}

/**
 * Where an unpaid withdrawal stands and whether the next call is due (its amount is fixed already):
 * - `ready`: HyperEVM holds the USDC for it and every one before it; one processWithdrawal pays it;
 * - `coming`: its USDC is on its way from HyperCore (a block or two);
 * - `closing`: its share of positions is being closed for it.
 * While not ready, processWithdrawal is asked again every CLOSE_RETRY_S (it brings what is free, or closes what is
 * missing). `key` names the due call (empty when none), so the page sends each one once.
 */
export function withdrawalStage(input: {
  withdrawal: WithdrawalRow;
  now: number;
  /** payoutCash, and what this and every earlier withdrawal are still owed (cumAssets − cumPaid). */
  cash: bigint;
  owedThrough: bigint | null;
  /** When the page last sent processWithdrawal for it (0: never). */
  lastAsk: number;
}): { stage: 'ready' | 'coming' | 'closing'; key: string; retryAt: number } {
  const { withdrawal, now } = input;
  const stage = withdrawal.round > 0 ? 'closing' : 'coming';
  if (input.owedThrough === null) return { stage, key: '', retryAt: 0 };
  if (input.cash >= input.owedThrough) {
    return { stage: 'ready', key: `${withdrawal.id}:pay:${input.cash}`, retryAt: 0 };
  }
  const retryAt = (input.lastAsk || withdrawal.requestedAt) + CLOSE_RETRY_S;
  return { stage, key: now >= retryAt ? `${withdrawal.id}:more:${retryAt}` : '', retryAt };
}
