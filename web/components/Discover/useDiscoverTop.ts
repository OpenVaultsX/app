'use client';

import { useState } from 'react';

import { useStableRanking } from '@/lib/hooks/useStableRanking';
import { curated, type CuratedKey, heroSeries, topThisMonth, vaultOfTheWeek } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** How many vaults the month's list ranks under the vault of the week. */
const TOP_COUNT = 5;
/** The deposit each row follows through the 30 days, USD. */
export const DEPOSIT = 1_000;

/** A point of a vault's record: unix seconds and the value the return is read from (share price or PnL index). */
type Point = { time: number; value: number };

/** A deposit of DEPOSIT at the start of the record: what it is worth now and the least it was worth on the way; null
 *  under two points. */
export function followDeposit(points: readonly Point[]): { now: number; low: number } | null {
  if (points.length < 2 || points[0].value <= 0) return null;
  const start = points[0].value;
  let min = Infinity;
  for (const p of points) min = Math.min(min, p.value);
  return { now: (DEPOSIT * points[points.length - 1].value) / start, low: (DEPOSIT * min) / start };
}

/**
 * The top of Discover: the vault of the week, the month's ranked list (the week's vault left out of it) and the
 * curated list of the chosen tab, each ranked once the list's sources have settled (null until then).
 */
export function useDiscoverTop({ vaults, settled }: { vaults: VaultStats[]; settled: boolean }) {
  const [tab, setTab] = useState<CuratedKey>('top');
  const candidates = settled ? vaults : null;
  const weekRank = useStableRanking(candidates, (list) => {
    const best = vaultOfTheWeek(list);
    return best ? [best] : [];
  });
  const month = useStableRanking(candidates, (list) => topThisMonth(list, TOP_COUNT + 1));
  const list = useStableRanking(candidates, (list) => curated(list, tab), tab);
  const ready = Boolean(month && weekRank && list);
  const week = weekRank?.[0] ?? null;
  return {
    tab,
    setTab,
    ready,
    week,
    top: (month ?? []).filter((v) => v.address !== week?.address).slice(0, TOP_COUNT),
    list: list ?? [],
    /** A deposit of DEPOSIT 30 days ago, in whole dollars as shown: worth now and its low on the way. */
    followed: (v: VaultStats) => {
      const d = followDeposit(heroSeries(v));
      return { now: d ? Math.round(d.now) : null, low: d ? Math.round(d.low) : null };
    },
  };
}
