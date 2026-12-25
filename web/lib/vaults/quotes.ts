import type { VaultDetails } from '@/lib/hooks/useVault';
import type { WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import type { CoreAccountView } from '@/lib/types/core';
import { TradingMode } from '@/lib/types/vault';

import { depositCap, withdrawQuote } from './math';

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

/** Notionals (USDC) of the vault's open perp positions and held tokens other than USDC, from its HyperCore account.
 *  Token values use the cost basis Hyperliquid keeps (the devnet keeps none: those count as 0). */
export function closableNotionals(core: CoreAccountView | undefined): bigint[] {
  if (!core) return [];
  return [
    ...core.positions.map((p) => toUsdc(Math.abs(p.positionValue))),
    ...core.spot.filter((b) => b.coin !== 'USDC').map((b) => toUsdc(b.entryNtl ?? 0)),
  ];
}

/** What a withdrawal of `shares` pays at the leaver's price (quotePrices), with the inputs the contract will use. */
export function withdrawQuoteFor(input: {
  shares: bigint;
  /** The leaver's side of quotePrices; the share price when it is not read yet. */
  price: bigint;
  /** The withdrawer's average entry price (OpenVault.entryPrice) and whether they are the leader. */
  entryPrice: bigint;
  isLeader: boolean;
  details: VaultDetails;
  core: CoreAccountView | undefined;
  takerFeeBps: number;
}) {
  const { details } = input;
  return withdrawQuote({
    shares: input.shares,
    price: input.price,
    entryPrice: input.entryPrice,
    isLeader: input.isLeader,
    strict: details.state.mode === TradingMode.Strict,
    performanceFeeBps: details.performanceFeeBps,
    closeFeeBps: details.closeFeeBps,
    closeSlippageBps: details.closeSlippageBps,
    takerFeeBps: input.takerFeeBps,
    supply: details.state.totalSupply,
    notionals: closableNotionals(input.core),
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
 * While not ready, processWithdrawal is asked again every `retryDelay` (the platform's closeRetryDelay: it brings what
 * is free, or closes what is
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
  /** VaultFactory.tunables().closeRetryDelay, seconds. */
  retryDelay: number;
}): { stage: 'ready' | 'coming' | 'closing'; key: string; retryAt: number } {
  const { withdrawal, now } = input;
  const stage = withdrawal.round > 0 ? 'closing' : 'coming';
  if (input.owedThrough === null) return { stage, key: '', retryAt: 0 };
  if (input.cash >= input.owedThrough) {
    return { stage: 'ready', key: `${withdrawal.id}:pay:${input.cash}`, retryAt: 0 };
  }
  const retryAt = (input.lastAsk || withdrawal.requestedAt) + input.retryDelay;
  return { stage, key: now >= retryAt ? `${withdrawal.id}:more:${retryAt}` : '', retryAt };
}
