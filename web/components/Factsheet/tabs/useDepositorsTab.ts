'use client';

import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import { holderResultsOf, holderRowsOf, useAllDepositors, type HolderRow } from '@/lib/data';
import type { VaultContract } from '@/lib/vaults/contract';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { depositorFigures, holderResults, type VaultStats } from '@/lib/vaults/stats';

/** The leader's row first (the seed and later deposits), the ten largest depositors, the platform's fee shares last. */
export function topHolders<H extends Pick<HolderRow, 'role'>>(holders: readonly H[]): H[] {
  return [
    ...holders.filter((h) => h.role === 'leader'),
    ...holders.filter((h) => h.role === 'depositor').slice(0, 10),
    ...holders.filter((h) => h.role === 'platform'),
  ];
}

/** The depositors tab: who holds the vault, each one's share and result, and the summary line. */
export function useDepositorsTab(
  vault: Address,
  details: VaultContract,
  history: VaultHistory | undefined,
  stat: VaultStats | undefined,
) {
  const price = details.sharePrice ? sharesToNumber(details.sharePrice) : 0;
  // The depositors through the data-source protocol (lib/data): the full record where a source has one, else the
  // event log the page read.
  const rows = useAllDepositors({
    address: vault,
    kind: kindOfMode(details.state.mode),
    leader: details.state.leader,
    price,
  });
  const results = rows
    ? holderResultsOf(rows)
    : history
      ? holderResults(history.holderEvents, price, details.state.leader, feeHolders)
      : [];
  const tvl = stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n);
  const holders: HolderRow[] = rows ? holderRowsOf(rows) : results.map((r) => ({ ...r, role: 'depositor' as const }));
  const top = topHolders(holders);
  return {
    loading: !history && !rows,
    count: results.length,
    figures: depositorFigures(results),
    top,
    largest: Math.max(1, ...top.map((h) => h.value)),
    shareOf: (value: number) => (tvl ? value / tvl : 0),
  };
}
