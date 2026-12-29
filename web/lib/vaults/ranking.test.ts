import { describe, expect, it } from 'vitest';

import { withTieBreak } from '@/lib/math/ranking';

import { inOrder, RERANK_S, stableRanking, type Ranking } from './ranking';

type V = { address: string; month: number | null; tvl: number };
const v = (address: string, month: number | null, tvl = 20_000): V => ({ address, month, tvl });
const byMonth = withTieBreak<V>((a, b) => (b.month ?? 0) - (a.month ?? 0));
const rank = (vaults: readonly V[]) => [...vaults].filter((x) => x.month !== null).sort(byMonth);
const NOW = 1_800_000_000;

describe('stableRanking', () => {
  it('produces no ranking from partial data: nothing until the candidate set is whole', () => {
    expect(stableRanking(null, null, NOW, rank)).toBeNull();
    expect(inOrder(null, [v('0xa', 0.1)])).toBeNull();
    // A ranking already shown stands while a refresh leaves the set unsettled again.
    const shown: Ranking = { order: ['0xa'], rankedAt: NOW };
    expect(stableRanking(shown, null, NOW + 10, rank)).toBe(shown);
  });

  it('ranks once the set is whole, with the address breaking ties so equal figures never swap', () => {
    const first = stableRanking(null, [v('0xb', 0.2), v('0xa', 0.2), v('0xc', 0.5), v('0xd', null)], NOW, rank);
    expect(first).toEqual({ order: ['0xc', '0xa', '0xb'], rankedAt: NOW });
  });

  it('keeps the order through refreshes until the re-rank tick, values updating in place', () => {
    const first = stableRanking(null, [v('0xa', 0.3), v('0xb', 0.1)], NOW, rank)!;
    // 30 s later B overtook A and C arrived: the order stands, the rows carry the new figures, C waits.
    const refreshed = [v('0xa', 0.1), v('0xb', 0.4), v('0xc', 0.9)];
    const kept = stableRanking(first, refreshed, NOW + 30, rank);
    expect(kept).toBe(first);
    expect(inOrder(kept, refreshed)).toEqual([v('0xa', 0.1), v('0xb', 0.4)]);
    // A vault that left the set drops out without a re-rank.
    expect(inOrder(kept, [v('0xb', 0.4)])).toEqual([v('0xb', 0.4)]);
    // At the tick the panel re-ranks from the latest figures.
    const reranked = stableRanking(first, refreshed, NOW + RERANK_S, rank)!;
    expect(reranked.order).toEqual(['0xc', '0xb', '0xa']);
    expect(reranked.rankedAt).toBe(NOW + RERANK_S);
  });

  it('re-ranks at once when the rule changes (a panel tab), and holds only refreshes within a rule', () => {
    const byTvl = (vaults: readonly V[]) => [...vaults].sort(withTieBreak<V>((a, b) => b.tvl - a.tvl));
    const list = [v('0xa', 0.3, 1000), v('0xb', 0.1, 5000)];
    const top = stableRanking(null, list, NOW, rank, 'top')!;
    expect(top.order).toEqual(['0xa', '0xb']);
    // Ten seconds later the user opens another tab: its own order shows at once, not the held one.
    const skin = stableRanking(top, list, NOW + 10, byTvl, 'skin')!;
    expect(skin.order).toEqual(['0xb', '0xa']);
    expect(skin.key).toBe('skin');
    // Back to the first tab: ranked again (its hold was for the other tab's rule).
    expect(stableRanking(skin, list, NOW + 20, rank, 'top')!.order).toEqual(['0xa', '0xb']);
    // Within one tab a refresh is held.
    expect(stableRanking(skin, [v('0xa', 0.3, 9000), v('0xb', 0.1, 5000)], NOW + 20, byTvl, 'skin')).toBe(skin);
  });

  it('matches addresses whatever their case', () => {
    const ranking = stableRanking(null, [v('0xAB', 0.1)], NOW, rank);
    expect(inOrder(ranking, [v('0xab', 0.2)])).toEqual([v('0xab', 0.2)]);
  });
});
