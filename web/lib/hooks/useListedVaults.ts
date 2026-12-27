'use client';

import { useMemo } from 'react';

import { useHyperliquidVaults } from '@/lib/hooks/useHyperliquidVaults';
import { useMyDeposits } from '@/lib/hooks/useMyDeposits';
import { useVaultHistories } from '@/lib/hooks/useVaultHistory';
import { useVaultList } from '@/lib/hooks/useVaults';
import { apr, returnOver, windowed } from '@/lib/performance/metrics';
import { TradingMode } from '@/lib/types/vault';
import { usdcToNumber } from '@/lib/utils/format';
import { isEmptyVault } from '@/lib/vaults/empty';
import { pathFigures, type ListedVault, type VaultTag } from '@/lib/vaults/listing';

const MONTH = 30 * 86_400;

/** USD earned for holders over the last `seconds` of the history. */
const earnedOver = (points: { time: number; earned: number }[], seconds: number) => {
  const last = points.at(-1);
  if (!last) return null;
  const first = points.find((p) => p.time >= last.time - seconds) ?? points[0];
  return last.earned - first.earned;
};

/**
 * Our vaults and Hyperliquid's in one list, with the connected wallet's stake on each. Shared by the landing page,
 * the vault list and the deposits panel; the reads behind it are cached, so using it in several places costs nothing.
 */
export function useListedVaults() {
  const ours = useVaultList();
  // The same sample count as the vault page (HISTORY_SAMPLES): one cache entry per vault for both.
  const histories = useVaultHistories(ours.vaults.map((vault) => vault.address));
  const hyperliquid = useHyperliquidVaults();
  const myDeposits = useMyDeposits(ours.vaults.map((vault) => vault.address));
  const mine = myDeposits.data;
  const ourListed = useMemo<ListedVault[]>(
    () =>
      ours.vaults.map((vault, i) => {
        const points = histories[i]?.data?.points ?? [];
        const depositors = histories[i]?.data?.depositors;
        const totalShares = depositors?.reduce((sum, depositor) => sum + depositor.shares, 0n) ?? 0n;
        const leaderShares =
          depositors?.find((depositor) => depositor.account.toLowerCase() === vault.state.leader.toLowerCase())
            ?.shares ?? 0n;
        const tags: VaultTag[] = [vault.state.mode === TradingMode.Strict ? 'strict' : 'agent'];
        if (vault.state.emergency) tags.push('stopped');
        return {
          source: 'openvaults',
          address: vault.address,
          name: vault.name,
          leader: vault.state.leader,
          depositsClosed: vault.depositsClosed,
          tags,
          tvl: vault.netAssets !== null ? usdcToNumber(vault.netAssets) : 0,
          month: isEmptyVault(vault.netAssets) ? null : returnOver(points, MONTH),
          apr: isEmptyVault(vault.netAssets) ? null : apr(points),
          week: isEmptyVault(vault.netAssets) ? null : returnOver(points, 7 * 86_400),
          pnlMonth: earnedOver(points, MONTH),
          pnlAll: points.at(-1)?.earned ?? null,
          pnlDay: earnedOver(points, 86_400),
          ...(isEmptyVault(vault.netAssets)
            ? { drawdown: null, consistency: null }
            : pathFigures(windowed(points, MONTH).map((point) => point.sharePrice))),
          createdAt: points[0]?.time ?? null,
          spark: windowed(points, MONTH).map((point) => point.sharePrice),
          followers: depositors ? depositors.length : null,
          leaderShare: totalShares > 0n ? Number((leaderShares * 1_000_000n) / totalShares) / 1e6 : null,
          leaderFee: null,
        };
      }),
    [ours.vaults, histories],
  );

  const all = useMemo(
    () =>
      [...ourListed, ...(hyperliquid.data ?? [])].map((vault) => {
        const stake = mine?.get(vault.address.toLowerCase());
        return stake ? { ...vault, mine: stake } : vault;
      }),
    [ourListed, hyperliquid.data, mine],
  );

  /** Vaults the wallet has money in, largest stake first. */
  const mineList = useMemo(
    () => all.filter((vault) => vault.mine).sort((x, y) => (y.mine ?? 0) - (x.mine ?? 0)),
    [all],
  );

  return { ours, histories, hyperliquid, myDeposits, mine, ourListed, all, mineList };
}
