'use client';

import type { Address } from 'viem';

import { useTradesClock } from '@/components/Trades/useTradesTable';
import { fillsToTradeRows, useActivity, useFills, useTrades } from '@/lib/data';
import type { VaultContract } from '@/lib/vaults/contract';
import { kindOfMode } from '@/lib/vaults/kinds';
import { stopReasonKey } from '@/lib/vaults/stopReason';

/** The activity tab: the vault's trades (or the API's raw fills), its money flows and the withdrawal queue. */
export function useActivityTab(vault: Address, details: VaultContract) {
  // The account's fills and the vault's own events through the data-source protocol (lib/data): every fill the
  // indexer's node saw and the full event history where it answers, page by page; else the API's latest fills and the
  // event log the page read.
  const feed = useActivity(vault, 10);
  // Trades (fills grouped per burst, every one of this vault's) where the indexer answers; its raw fills otherwise,
  // read only then.
  const trades = useTrades({ vault, all: true, limit: 10 });
  const now = useTradesClock();
  const viaIndexer = trades.served && !trades.failed;
  const fills = useFills(viaIndexer ? undefined : vault, 10);
  const recent = fills.rows;
  const flows = feed.rows.filter((a) => a.kind !== 'paid');
  return {
    feed,
    trades,
    fills,
    now,
    viaIndexer,
    hasFills: recent.length > 0,
    fillRows: () => fillsToTradeRows(recent, vault, kindOfMode(details.state.mode)),
    flows,
    // A stop says why where its source gave the reason ("Retired by the leader"), else "stopped the vault".
    stopReasonOf: (a: (typeof flows)[number]) => (a.kind === 'emergency' ? stopReasonKey(a.reason) : null),
  };
}
