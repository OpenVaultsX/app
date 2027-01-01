'use client';

import { useMemo } from 'react';

import { useTradesClock } from '@/components/Trades/useTradesTable';
import { capPerVault, usePlatform, useTrades } from '@/lib/data';
import { discoverable } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** Rows the block holds (it scrolls inside the frame), at most BIG_TRADES_PER_VAULT of one vault. */
export const BIG_TRADES_ROWS = 30;
const BIG_TRADES_PER_VAULT = 3;

/** The large trades of the listed vaults, live, and the indexer's count of the day. */
export function useBigTrades(vaults: VaultStats[] | null) {
  const trades = useTrades({ limit: BIG_TRADES_ROWS * 2, perVault: BIG_TRADES_PER_VAULT });
  const platform = usePlatform();
  const now = useTradesClock();
  const listed = useMemo(
    () => (vaults ? new Map(discoverable(vaults).map((v) => [v.address.toLowerCase(), v])) : null),
    [vaults],
  );
  const rows = useMemo(
    () =>
      listed && trades.answered
        ? capPerVault(
            trades.rows.filter((r) => listed.has(r.vault.toLowerCase())),
            BIG_TRADES_PER_VAULT,
          )
        : null,
    [listed, trades.answered, trades.rows],
  );
  return {
    served: trades.served,
    failed: trades.failed,
    rows: trades.failed && !rows ? [] : rows,
    listed,
    now,
    day: platform.data?.trades?.day ?? null,
    asOf: trades.asOf,
  };
}
