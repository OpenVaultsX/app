'use client';

import { useState } from 'react';
import { useAccount } from 'wagmi';

import { useRouter } from '@/i18n/routing';
import { isLedBy, PERIOD_FIELD, sortTable, type Period, type TableSort } from '@/lib/vaults/discover';
import type { GapField, VaultStats } from '@/lib/vaults/stats';

/** The table's sort (Discover's order until a header is clicked) and the way a row opens. */
export function useVaultTable({ vaults, period }: { vaults: VaultStats[]; period: Period }) {
  const { address } = useAccount();
  const router = useRouter();
  const [sort, setSort] = useState<{ key: TableSort; ascending: boolean } | null>(null);
  return {
    sort,
    rows: sort ? sortTable(vaults, sort.key, sort.ascending, period) : vaults,
    /** A click on a header: that column, descending first, then the other way. */
    sortBy: (key: TableSort) => setSort({ key, ascending: sort?.key === key ? !sort.ascending : false }),
    /** The field whose gap explains a "—" in a column. */
    gapField: (key: TableSort): GapField | null =>
      key === 'return' ? PERIOD_FIELD[period] : key === 'tvl' ? null : key,
    isYours: (vault: VaultStats) => isLedBy(vault, address),
    open: (href: string) => router.push(href),
  };
}
