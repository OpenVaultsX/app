import type { VaultDetails } from '@/lib/hooks/useVault';
import type { WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';

import { depositCap, withdrawQuote } from './math';

/**
 * What the vault page derives from on-chain reads, as plain functions: the page and the parity tests against the
 * contracts (scripts/parity) run exactly this code.
 */

/** A HyperCore USD amount the page holds as a number, back in USDC units. */
const toUsdc = (usd: number) => BigInt(Math.round(usd * 1e6));

/** Notionals (USDC) of the vault's open perp positions, and the values of its held tokens other than USDC, from its
 *  HyperCore account. Token values use the cost basis Hyperliquid keeps (the devnet keeps none: those count as 0). */
export function closableNotionals(core: CoreAccountView | undefined): { perps: bigint[]; spots: bigint[] } {
  if (!core) return { perps: [], spots: [] };
  return {
    perps: core.positions.map((p) => toUsdc(Math.abs(p.positionValue))),
    spots: core.spot.filter((b) => b.coin !== 'USDC').map((b) => toUsdc(b.entryNtl ?? 0)),
  };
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
  /** The band the withdrawer chose for the closes (bps) and the platform's taker fee. */
  maxSlippageBps: number;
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
    maxSlippageBps: input.maxSlippageBps,
    takerFeeBps: input.takerFeeBps,
    supply: details.state.totalSupply,
    ...closableNotionals(input.core),
  });
}

/** Most USDC `isLeader` (or anyone else) can deposit now, null when unlimited. */
export function depositCapFor(details: VaultDetails, leaderShares: bigint, isLeader: boolean, pendingBurned = 0n) {
  return depositCap({
    leaderShares,
    pendingBurned,
    supply: details.state.totalSupply,
    minShareBps: details.minLeaderShareBps,
    price: details.sharePrice ?? 0n,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeePpm: details.platformEntryFeePpm,
    isLeader,
  });
}

/** USDC on HyperEVM that can pay withdrawals: payouts held for owners the USDC contract refused are kept apart
 *  (OpenVault._cash). */
export function payoutCash(vaultUsdc: bigint, totalUnclaimed: bigint): bigint {
  return vaultUsdc > totalUnclaimed ? vaultUsdc - totalUnclaimed : 0n;
}

/**
 * Where an unpaid withdrawal stands (its amount is fixed already):
 * - `closing`: its closing round is still going out (a public vault, a chunk per call);
 * - `resolving`: its closes are out; once they have landed the next call reads what filled;
 * - `ready`: resolved, and HyperEVM holds the USDC for it and every one before it; one processWithdrawal pays it;
 * - `coming`: resolved; its USDC is on its way from HyperCore (a block or two).
 */
export function withdrawalStage(input: {
  withdrawal: Pick<WithdrawalRow, 'closes' | 'sentBlock' | 'resolved'>;
  /** payoutCash, and what this and every earlier withdrawal are still owed (cumAssets − cumPaid). */
  cash: bigint;
  owedThrough: bigint;
}): 'closing' | 'resolving' | 'ready' | 'coming' {
  const { withdrawal: w } = input;
  if (!w.resolved) return w.closes && w.sentBlock === 0n ? 'closing' : 'resolving';
  return input.cash >= input.owedThrough ? 'ready' : 'coming';
}

/**
 * The perp markets an API vault's withdrawal lists for its closes (the contract cannot list its own positions): the
 * markets with positions, the largest notional first, at most `max` of them (past about ten the call outgrows a
 * small block), given back in increasing asset order as the contract requires. `left` counts the positions not
 * listed: the withdrawer's share of them stays with the vault, charged as if closed.
 */
export function closeMarketsFor(
  core: CoreAccountView | undefined,
  markets: readonly Pick<Market, 'kind' | 'coin' | 'asset'>[],
  max: number,
): { markets: number[]; left: number } {
  const open = (core?.positions ?? [])
    .map((position) => ({
      asset: markets.find((m) => m.kind === 'perp' && m.coin === position.coin)?.asset,
      notional: Math.abs(position.positionValue),
    }))
    .filter((p): p is { asset: number; notional: number } => p.asset !== undefined)
    .sort((a, b) => b.notional - a.notional);
  const listed = open.slice(0, max).map((p) => p.asset);
  return { markets: [...new Set(listed)].sort((a, b) => a - b), left: Math.max(0, open.length - listed.length) };
}
