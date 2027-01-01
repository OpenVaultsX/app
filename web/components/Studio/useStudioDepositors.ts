'use client';

import { useState } from 'react';

import type { HolderRow } from '@/lib/data';

export type SortKey = 'since' | 'putIn' | 'value' | 'result';
export type Sort = { key: SortKey; asc: boolean };

const RANK: Record<HolderRow['role'], number> = { leader: 0, depositor: 1, platform: 2 };

/** The leader pinned first, the depositors in the chosen order, the platform's fee shares last. */
export function sortHolders<R extends Pick<HolderRow, 'role' | SortKey>>(rows: readonly R[], sort: Sort): R[] {
  return [...rows].sort((a, b) => RANK[a.role] - RANK[b.role] || (a[sort.key] - b[sort.key]) * (sort.asc ? 1 : -1));
}

/** The depositors table's sort: by value, largest first, until a header is clicked (again: the other way). */
export function useStudioDepositors(all: HolderRow[]) {
  const [sort, setSort] = useState<Sort>({ key: 'value', asc: false });
  return {
    sort,
    rows: sortHolders(all, sort),
    sortBy: (key: SortKey) => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false })),
  };
}
