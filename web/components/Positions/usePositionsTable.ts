'use client';

import { useMemo, useState } from 'react';

import type { PositionRow } from './PositionsTable';

export type SortKey = 'coin' | 'notional' | 'pnl';
export type Column = 'market' | 'notional' | 'share' | 'pnl';
export type Sort = { key: SortKey; column: Column; ascending: boolean };

/** The positions in the order of the header clicked: the coin, the notional (the share follows it) or the PnL. */
export function sortPositions<P extends PositionRow>(positions: readonly P[], sort: Sort): P[] {
  const value = (p: P) =>
    sort.key === 'coin' ? p.coin : sort.key === 'pnl' ? p.unrealizedPnl : Math.abs(p.positionValue);
  return [...positions].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
    return sort.ascending ? order : -order;
  });
}

/**
 * The vault pages' positions table: the sort (a second click on a header turns the order round), the rows in that
 * order, the total notional the share is of, and whether any position is on a HIP-3 dex.
 */
export function usePositionsTable<P extends PositionRow>(positions: readonly P[]) {
  const [sort, setSort] = useState<Sort>({ key: 'notional', column: 'notional', ascending: false });
  const rows = useMemo(() => sortPositions(positions, sort), [positions, sort]);
  return {
    rows,
    total: positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0),
    dexes: positions.some((p) => p.dex),
    sortOf: (column: Column) => (sort.column === column ? (sort.ascending ? 'ascending' : 'descending') : 'none'),
    sortBy: (column: Column, key: SortKey) =>
      setSort({ key, column, ascending: sort.column === column ? !sort.ascending : key === 'coin' }),
  };
}
