'use client';

import { useMemo, useRef } from 'react';

import { useNow } from '@/lib/hooks/useNow';
import { inOrder, RERANK_S, stableRanking, type Ranked, type Ranking } from '@/lib/vaults/ranking';

/**
 * A panel's ranking that does not jump (lib/vaults/ranking): null until `candidates` is the whole set (the caller
 * passes null while the list's sources have not all answered), then the rows in an order computed once and kept
 * until the next minute's tick, their values updating in place. `rank` is the panel's rule over the candidates;
 * `ruleKey` names it (a tab), so a change of rule re-ranks at once instead of waiting for the tick.
 */
export function useStableRanking<T extends Ranked>(
  candidates: readonly T[] | null,
  rank: (vaults: readonly T[]) => readonly T[],
  ruleKey?: string,
): T[] | null {
  const tick = useNow(RERANK_S * 1000);
  const ranking = useRef<Ranking | null>(null);
  ranking.current = stableRanking(ranking.current, candidates, tick, rank, ruleKey);
  const current = ranking.current;
  return useMemo(() => inOrder(current, candidates), [current, candidates]);
}
