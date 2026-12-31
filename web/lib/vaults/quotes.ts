import type { VaultDetails } from '@/lib/hooks/useVault';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';

import { depositCap, valueOf, withdrawQuote } from './math';

/**
 * What the vault page derives from on-chain reads, as plain functions: the page and the parity tests against the
 * contracts (scripts/parity) run exactly this code.
 */

/** A HyperCore USD amount the page holds as a number, back in USDC units. */
const toUsdc = (usd: number) => BigInt(Math.round(usd * 1e6));

/** The vault's perp positions' notional and held tokens' value other than USDC (at the cost basis Hyperliquid
 *  keeps; the devnet keeps none: 0), together (USDC): what the close fee and the round fee are charged on. */
export function closableNotional(core: CoreAccountView | undefined): bigint {
  if (!core) return 0n;
  const perps = core.positions.reduce((sum, p) => sum + toUsdc(Math.abs(p.positionValue)), 0n);
  const spots = core.spot.filter((b) => b.coin !== 'USDC').reduce((sum, b) => sum + toUsdc(b.entryNtl ?? 0), 0n);
  return perps + spots;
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
}) {
  const { details } = input;
  return withdrawQuote({
    shares: input.shares,
    price: input.price,
    entryPrice: input.entryPrice,
    isLeader: input.isLeader,
    performanceFeeBps: details.performanceFeeBps,
    closeFeeBps: details.closeFeeBps,
    supply: details.state.totalSupply,
    notional: closableNotional(input.core),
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
 * Where an unpaid withdrawal stands (paid at fulfilment: its shares wait, priced when paid):
 * - `ready`: HyperEVM holds the USDC for it and every one before it at today's price; one processWithdrawal pays it;
 * - `coming`: its USDC is on its way from HyperCore (a block or two), or a closing round frees it first.
 */
export function withdrawalStage(input: {
  /** payoutCash, and what this and every earlier withdrawal need at today's unit price (`needThrough`). */
  cash: bigint;
  needThrough: bigint;
}): 'ready' | 'coming' {
  return input.cash >= input.needThrough ? 'ready' : 'coming';
}

/** A queued record as the stage reads it: its id and the shares still waiting. */
export type QueuedRecord = { id: bigint; unpaid: bigint };

/** What record `id` and every record before it still need at exit price `pOut` (USDC): each one's unpaid shares at
 *  `pOut` (OpenVaultBase._need). */
export function needThrough(rows: readonly QueuedRecord[], id: bigint, pOut: bigint): bigint {
  let need = 0n;
  for (const row of rows) {
    if (row.id > id || row.unpaid === 0n) continue;
    need += valueOf(row.unpaid, pOut);
  }
  return need;
}

/**
 * The perp markets an API vault's withdrawal lists for the closing rounds (the contract cannot list its own
 * positions): the markets with positions, the largest notional first, at most `max` of them (past about ten the call
 * outgrows a small block), given back in increasing asset order as the contract requires. `left` counts the positions
 * not listed: this call's round leaves them alone (a later call's list can close them).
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
