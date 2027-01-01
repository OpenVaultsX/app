'use client';

import { useState } from 'react';
import type { Address } from 'viem';

import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { useTradesClock } from '@/components/Trades/useTradesTable';
import { useDepositors, useTrades, useVault, withHlRecord } from '@/lib/data';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useHyperliquidVaultDetail } from '@/lib/hooks/useVaultDetail';
import { fromQuery, mergeStates } from '@/lib/sync/status';
import { useHyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { useHyperliquidVaults } from '@/lib/hooks/useHyperliquidVaults';
import { useNow } from '@/lib/hooks/useNow';
import { sameAddress } from '@/lib/utils/address';
import { hyperliquidStats } from '@/lib/vaults/adapters/hyperliquid';
import { depositStateOfDetails } from '@/lib/vaults/depositGate';
import { DAY } from '@/lib/vaults/stats';

export const TABS = ['positions', 'trades', 'depositors', 'about'] as const;
export type Tab = (typeof TABS)[number];

/** The page of a native Hyperliquid vault: its details, key figures, positions, trades and depositors. */
export function useHyperliquidVaultView(vault: Address) {
  const details = useHyperliquidVault(vault);
  const { data, isLoading, error } = details;
  const list = useHyperliquidVaults();
  // Everything here is Hyperliquid's: vaultDetails, the stats file and the vault's account (the detail hook's read).
  const account = useCoreAccount(vault, true);
  useSyncReport({ hyperliquid: mergeStates([fromQuery(details), fromQuery(list), fromQuery(account)]) });
  const now = useNow(60_000);
  const detail = useHyperliquidVaultDetail(vault);
  const [tab, setTab] = useState<Tab>('positions');
  // The vault's trades (its fills grouped per burst) from the indexer; the tab exists only where it answers.
  const trades = useTrades({ vault, all: true, limit: 10 });
  const tradesClock = useTradesClock();
  const tabs = trades.served ? TABS : TABS.filter((k) => k !== 'trades');
  // The vault's record and its depositors through the data-source protocol (lib/data): every depositor from the
  // vault's ledger on the indexer's node (the API lists at most 100), with put-in, taken-out and the equity read per
  // wallet, a page at a time; else the API's follower list (equity and PnL only). For a child vault the record names
  // the parent.
  const ref = { address: vault, kind: 'hyperliquid' as const };
  const { record } = useVault(ref);
  const parentOfChild = record?.parent ?? null;
  const depositorPages = useDepositors(ref);

  if (isLoading) return { state: 'loading' as const };
  if (error || !data) return { state: 'missing' as const };

  // The deposit verdict from this page's own vaultDetails read (lib/math/deposits): the header pill, the way in and
  // the deep link (#deposit) all follow it.
  const deposits = depositStateOfDetails(vault, data);
  // The stats-file row adds the creation time; the same adapter as Discover makes every figure below.
  const row = list.data?.find((v) => sameAddress(v.address, vault)) ?? null;
  const stat = withHlRecord(
    hyperliquidStats(
      { address: vault, name: data.name, leader: data.leader, relationship: data.relationship.type },
      row,
      { status: 'ready', figures: data.figures },
      now,
    ),
    record,
  );
  const fullList = depositorPages.answered
    ? depositorPages.rows.filter((d) => d.role === 'depositor' && (d.holding || (d.putIn ?? 0) > 0))
    : null;

  return {
    state: 'ready' as const,
    vault,
    data,
    protocol: data.relationship.type === 'parent',
    child: data.relationship.type === 'child',
    deposits,
    stat,
    ledger: record?.ledger ?? null,
    holdersNow: record?.ledger?.holders ?? record?.depositors?.count ?? null,
    lockDays: Math.round((stat.lockupSeconds ?? 0) / DAY),
    capped: stat.depositorsCapped === true,
    parentOfChild,
    detail,
    positions: detail.account?.positions ?? [],
    tab,
    setTab,
    tabs,
    trades,
    tradesClock,
    fullList,
    depositorPages,
  };
}

export type HyperliquidVaultModel = Extract<ReturnType<typeof useHyperliquidVaultView>, { state: 'ready' }>;
