import { SMALL_BLOCK_GAS } from '@/lib/config/constants';

import { creationEstimate, marketsGas } from './formMath';

/**
 * How a public vault's market list is set up in small blocks (docs/SECURITY_REVIEW.md "Draft public vaults"): as many
 * markets as fit go with `createVault`, the rest follow in `listMarkets` calls of the draft, each the most that fits a
 * small block (3M gas) with the site's 30% margin, and `start` fixes the list. The per-market figures are the
 * creation's (formMath, fitted to contracts/gas/creation.json): both run CoreValuation.listMarkets.
 */

/** A `listMarkets` call's own cost besides its markets: the transaction's 21,000 and the call into the vault. On the
 *  simulator one perp costs 95,275 in all, of which about 38,000 is the perp (test_gas_largestBatches); rounded up. */
export const LIST_CALL_GAS = 80_000n;
/** `start`: 665,251 on the simulator (its three CoreWriter actions at the simulator's price), plus the transaction. */
export const START_GAS = 690_000n;

/** The gas limit the site sends for an estimate (lib/contracts/write.ts adds 30%). */
const withMargin = (gas: bigint) => (gas * 13n) / 10n;
const fits = (gas: bigint) => withMargin(gas) <= SMALL_BLOCK_GAS;

/** A `listMarkets` call of these markets, as estimated (before the margin). */
export const listingEstimate = (markets: readonly number[]): bigint => LIST_CALL_GAS + marketsGas(markets);
/** The same as sent, with the margin. */
export const listingLimit = (markets: readonly number[]): bigint => withMargin(listingEstimate(markets));

/** The end of the longest run of `markets` from `from` whose call fits a small block; at least one market. */
function longestFit(markets: readonly number[], from: number, estimate: (list: readonly number[]) => bigint): number {
  let end = from;
  while (end < markets.length && fits(estimate(markets.slice(from, end + 1)))) end++;
  return Math.max(end, Math.min(from + 1, markets.length));
}

/** Markets in `listMarkets` calls, in order, each call the most that fits a small block. */
export function batchMarkets(markets: readonly number[]): number[][] {
  const batches: number[][] = [];
  for (let from = 0; from < markets.length;) {
    const end = longestFit(markets, from, listingEstimate);
    batches.push(markets.slice(from, end));
    from = end;
  }
  return batches;
}

export type DraftPlan = {
  /** Listed by `createVault`. */
  create: number[];
  /** Each a `listMarkets` call of the draft, in order. Empty: the creation holds the whole list. */
  batches: number[][];
};

/** The plan for a chosen list (duplicates dropped, order kept); `referral`: a referral code goes with the creation. */
export function splitMarkets(markets: readonly number[], referral = false): DraftPlan {
  const list = [...new Set(markets)];
  const first = longestFit(list, 0, (part) => creationEstimate(part, referral));
  return { create: list.slice(0, first), batches: batchMarkets(list.slice(first)) };
}

/** What the plan costs in gas as estimated: the creation, every batch and the start. */
export const planGas = (plan: DraftPlan, referral = false): bigint =>
  plan.batches.reduce((sum, batch) => sum + listingEstimate(batch), creationEstimate(plan.create, referral)) +
  START_GAS;

/** The wallet transactions of a plan: the creation, each batch, the start. */
export const planTransactions = (plan: DraftPlan): number => plan.batches.length + 2;

const setOf = (listed: Iterable<number>) => (listed instanceof Set ? listed : new Set(listed));

/** The chosen markets the vault has not listed yet (OpenVault.lists), in the chosen order. */
export const remainingMarkets = (chosen: readonly number[], listed: Iterable<number>): number[] => {
  const on = setOf(listed);
  return chosen.filter((asset) => !on.has(asset));
};

/** The batches with anything still to list, each with only those markets, and its place in the plan. */
export const batchesLeft = (
  batches: readonly (readonly number[])[],
  listed: Iterable<number>,
): { index: number; markets: number[] }[] => {
  const on = setOf(listed);
  return batches.flatMap((batch, index) => {
    const markets = batch.filter((asset) => !on.has(asset));
    return markets.length ? [{ index, markets }] : [];
  });
};

/** The plan's batches without `asset` (the platform no longer allows it), empty ones dropped. */
export const withoutMarket = (batches: readonly (readonly number[])[], asset: number): number[][] =>
  batches.map((batch) => batch.filter((a) => a !== asset)).filter((batch) => batch.length > 0);

/**
 * Calls packed into bundles a wallet may run as one transaction (EIP-5792 atomic): each bundle's limits together fit a
 * small block, in order; a call too big for any bundle goes alone.
 */
export function packCalls<T>(calls: readonly { limit: bigint; call: T }[]): T[][] {
  const bundles: T[][] = [];
  let room = 0n;
  for (const { limit, call } of calls) {
    if (bundles.length && limit <= room) {
      bundles[bundles.length - 1].push(call);
      room -= limit;
    } else {
      bundles.push([call]);
      room = SMALL_BLOCK_GAS - limit;
    }
  }
  return bundles;
}

/** The start's limit as sent. */
export const startLimit = withMargin(START_GAS);
