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

/** A token the vault's NAV counts (OpenVault.lists' tracked spots) and the oracle price it is valued at: the perp
 *  `oracle - 1`'s oracle in USD per whole token, null while it is not read. */
export type TrackedValue = { token: number; oraclePx: number | null };

/**
 * What the platform's close fee and the round fee are charged on (OpenVaultBase._closeBase): the perp notional of
 * every dex the account reads (`ntlPos`, what the account view's `exposure` sums) and the tracked tokens' balances at
 * their perp's oracle (CoreValuation.spotValue). Tokens the vault does not track count for nothing, as on the
 * chain; a tracked token whose oracle the page has not read yet counts at Hyperliquid's cost basis (the devnet keeps
 * none: 0) until it is.
 */
export function closableNotional(core: CoreAccountView | undefined, tracked: readonly TrackedValue[] = []): bigint {
  if (!core) return 0n;
  const perps = toUsdc(core.exposure);
  const spots = tracked.reduce((sum, t) => {
    const balance = core.spot.find((b) => b.token === t.token);
    if (!balance) return sum;
    return sum + toUsdc(t.oraclePx !== null ? balance.total * t.oraclePx : (balance.entryNtl ?? 0));
  }, 0n);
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
  /** What the fees are charged on (`closableNotional`). */
  notional: bigint;
  /** The platform's taker fee and whether a closing round goes out for the request (the simulated call sent one). */
  takerFeeBps?: number;
  roundOut?: boolean;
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
    notional: input.notional,
    takerFeeBps: input.takerFeeBps,
    locked: details.state.lockedShares,
    roundOut: input.roundOut,
  });
}

/** Most USDC `isLeader` (or anyone else) can deposit now, null when unlimited. `leaderShares` is the leader's
 *  balance and `leaderLocked` the part of it in the withdrawal queue (`locked(leader)`); `price` the deposit side of
 *  quotePrices, what the contract prices the deposit at (the share price where the page has not read it). */
export function depositCapFor(
  details: VaultDetails,
  leaderShares: bigint,
  isLeader: boolean,
  leaderLocked = 0n,
  price = details.sharePrice ?? 0n,
) {
  return depositCap({
    leaderShares,
    supply: details.state.totalSupply,
    minShareBps: details.minLeaderShareBps,
    price,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeePpm: details.platformEntryFeePpm,
    isLeader,
    leaderLocked,
    lockedShares: details.state.lockedShares,
  });
}

/** USDC on HyperEVM that can pay withdrawals from the balance and the payouts held for owners the USDC contract
 *  refused (OpenVault._cash, which also keeps apart what the distribution after a stop set aside; the page reads
 *  `idleAssets`, the same figure, where it can). */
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
