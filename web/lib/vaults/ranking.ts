/**
 * Stable rankings for the panels that order vaults (Top this month, vault of the week, the leader carousels). A
 * ranking is computed from one whole answer: never from the part of the list that has arrived so far (rows would
 * swap and the list would grow as reads land), and never more often than once a minute afterwards. Between two
 * ranks the order stands and the rows' values update in place; a vault that left the candidate set drops out, one
 * that joined waits for the next rank. Ties break on the address, so equal figures never swap.
 */

export type Ranked = { address: string };

export type Ranking = {
  /** Addresses in rank order (lower-cased). */
  order: string[];
  /** When the order was computed (unix seconds). */
  rankedAt: number;
  /** Which rule produced it (a panel's tab): a different key re-ranks at once, whatever the tick. */
  key?: string;
};

/** Seconds between two re-ranks. */
export const RERANK_S = 60;

const key = (v: Ranked) => v.address.toLowerCase();

/** A comparator with the address as the last word, so equal figures keep one order (lib/math/ranking). */
export { withTieBreak } from '@/lib/math/ranking';

/**
 * The ranking to show at `now`: null while the candidates are not whole (`candidates` null); the previous order while
 * it is younger than RERANK_S and was made by the same rule (`ruleKey`: a panel's tab); a fresh rank otherwise, so
 * switching tabs shows the new tab's order at once and only refreshes within a tab are held.
 */
export function stableRanking<T extends Ranked>(
  previous: Ranking | null,
  candidates: readonly T[] | null,
  now: number,
  rank: (vaults: readonly T[]) => readonly T[],
  ruleKey?: string,
): Ranking | null {
  if (candidates === null) return previous && previous.key === ruleKey ? previous : null;
  if (previous && previous.key === ruleKey && now - previous.rankedAt < RERANK_S) return previous;
  return { order: rank(candidates).map(key), rankedAt: now, key: ruleKey };
}

/** The rows in the ranking's order, each with its latest values; rows no longer among the candidates are left out. */
export function inOrder<T extends Ranked>(ranking: Ranking | null, candidates: readonly T[] | null): T[] | null {
  if (!ranking || candidates === null) return null;
  const byAddress = new Map(candidates.map((v) => [key(v), v]));
  return ranking.order.flatMap((address) => {
    const v = byAddress.get(address);
    return v ? [v] : [];
  });
}
