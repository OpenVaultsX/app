import type { VaultDetails } from '@/lib/hooks/useVault';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';

import { depositCap, withdrawQuote } from './math';

/**
 * What the vault page derives from on-chain reads, as plain functions: the page and the parity tests against the
 * contracts (scripts/parity) run exactly this code.
 */

/** A HyperCore USD amount the page holds as a number, back in USDC units. */
const toUsdc = (usd: number) => BigInt(Math.round(usd * 1e6));

/** The vault's open perp positions (notional, USDC) and held tokens other than USDC (value at the cost basis
 *  Hyperliquid keeps; the devnet keeps none: 0), each with its market's closing band (`bandOf`: VaultFactory.closeBps
 *  by order asset id; a position whose market the page cannot name gets the platform's default). */
export function closableSlices(
  core: CoreAccountView | undefined,
  markets: readonly Pick<Market, 'kind' | 'coin' | 'asset'>[],
  bandOf: (asset: number | undefined) => number,
): { label: string; notional: bigint; closeBps: number }[] {
  if (!core) return [];
  const perps = core.positions.map((p) => ({
    label: p.coin,
    notional: toUsdc(Math.abs(p.positionValue)),
    closeBps: bandOf(markets.find((m) => m.kind === 'perp' && m.coin === p.coin)?.asset),
  }));
  const spots = core.spot
    .filter((b) => b.coin !== 'USDC')
    .map((b) => ({
      label: b.coin,
      notional: toUsdc(b.entryNtl ?? 0),
      closeBps: bandOf(markets.find((m) => m.kind === 'spot' && m.coin === b.coin)?.asset),
    }));
  return [...perps, ...spots];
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
  markets: readonly Pick<Market, 'kind' | 'coin' | 'asset'>[];
  /** Each market's closing band (VaultFactory.closeBps) and the platform's taker fee. */
  bandOf: (asset: number | undefined) => number;
  takerFeeBps: number;
}) {
  const { details } = input;
  return withdrawQuote({
    shares: input.shares,
    price: input.price,
    entryPrice: input.entryPrice,
    isLeader: input.isLeader,
    performanceFeeBps: details.performanceFeeBps,
    closeFeeBps: details.closeFeeBps,
    takerFeeBps: input.takerFeeBps,
    supply: details.state.totalSupply,
    markets: closableSlices(input.core, input.markets, input.bandOf),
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
 * Where an unpaid withdrawal stands (its amount is fixed already):
 * - `ready`: HyperEVM holds the USDC for it and every one before it; one processWithdrawal pays it;
 * - `coming`: its USDC is on its way from HyperCore (a block or two), or a closing round frees it first.
 */
export function withdrawalStage(input: {
  /** payoutCash, and what this and every earlier withdrawal are still owed (cumAssets − cumPaid). */
  cash: bigint;
  owedThrough: bigint;
}): 'ready' | 'coming' {
  return input.cash >= input.owedThrough ? 'ready' : 'coming';
}

/**
 * The perp markets an API vault's withdrawal lists for the closing rounds (the contract cannot list its own
 * positions): the markets with positions, the largest notional first, at most `max` of them (past about ten the call
 * outgrows a small block), given back in increasing asset order as the contract requires. `left` counts the positions
 * not listed: the rounds leave them alone; the withdrawer's share of them is charged at the platform's default band.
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
