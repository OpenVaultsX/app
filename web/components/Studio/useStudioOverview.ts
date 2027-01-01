'use client';

import { useMemo, useState } from 'react';

import { feeHolders } from '@/lib/config/network';
import {
  holderResultsOf,
  holderRowsOf,
  useActivity,
  useAllDepositors,
  useSeries,
  type ActivityItem,
  type HolderRow,
} from '@/lib/data';
import { useNow } from '@/lib/hooks/useNow';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { DAY, depositorFigures, holderResults, type HolderResult } from '@/lib/vaults/stats';
import { dailyFlows, leaderFeeShares, newDepositorsSince, sizeChange, sizeLine } from '@/lib/vaults/studio';

import type { StudioProps } from './Studio';

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** The overview's figures for a period: size, depositors, flows, fee earned, the leader's stake, the activity. */
export function useStudioOverview({ vault, details, history, stat }: StudioProps) {
  const now = useNow(60_000);
  const [period, setPeriod] = useState<Period>(30);
  const price = details.sharePrice !== null ? sharesToNumber(details.sharePrice) : null;
  // The depositors and the vault's own events through the data-source protocol (lib/data): the full record where a
  // source has one, else the event log the page read itself (which the public RPC refuses past 1000 blocks, E1).
  const kind = kindOfMode(details.state.mode);
  const depositors = useAllDepositors({
    address: vault,
    kind,
    leader: details.state.leader,
    price,
  });
  const feed = useActivity(vault, 500);
  const activity: ActivityItem[] | undefined = feed.answered ? feed.rows : history?.activity;
  // The size line through the data layer: the indexer's TVL samples, else the chain's NAV samples (the event-log read
  // behind `history` fails on the public RPC, E1, so it cannot be the only source).
  const size = useSeries({ address: vault, kind }, 'tvl');
  const tvl = stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n);
  const shown = useMemo(() => sizeLine(size.data ?? [], now, period, tvl), [size.data, now, period, tvl]);
  const change = sizeChange(shown, tvl);
  const flows = useMemo(() => dailyFlows(activity ?? [], now, period), [activity, now, period]);
  const totalIn = flows.reduce((s, f) => s + f.in, 0);
  const totalOut = flows.reduce((s, f) => s + f.out, 0);
  const feeShares = history ? leaderFeeShares(history.holderEvents, details.state.leader) : null;
  const feeUsd = feeShares !== null && price !== null ? feeShares * price : null;
  const results = useMemo<HolderResult[] | null>(
    () =>
      depositors
        ? holderResultsOf(depositors)
        : history && price !== null
          ? holderResults(history.holderEvents, price, details.state.leader, feeHolders)
          : null,
    [depositors, history, price, details.state.leader],
  );
  const figures = results ? depositorFigures(results) : null;
  // The table lists every holder: the leader first (the seed and later deposits), the depositors, the platform's fee
  // shares last; the figures above count the depositors only.
  const holderRows = useMemo<HolderRow[]>(
    () => (depositors ? holderRowsOf(depositors) : (results ?? []).map((r) => ({ ...r, role: 'depositor' as const }))),
    [depositors, results],
  );
  const newDepositors = useMemo(() => {
    const since = now - period * DAY;
    if (depositors)
      return depositors.filter((d) => d.role === 'depositor' && d.since !== null && d.since >= since).length;
    return history ? newDepositorsSince(history.holderEvents, details.state.leader, since, feeHolders) : null;
  }, [depositors, history, details.state.leader, now, period]);
  const recent = [...(activity ?? [])]
    .filter((a) => a.kind === 'deposit' || a.kind === 'withdrawal' || a.kind === 'seed')
    .sort((a, b) => b.time - a.time)
    .slice(0, 8);
  const stake = stat?.leaderStake ?? null;

  // The event history may never arrive (the public RPC answers logs over at most 1000 blocks, knowledge E1): the page
  // does not wait for it. Without it, the contract's own read of the leader's shares tells a fresh vault apart.
  const loading = !history && !depositors && stake === null;
  // Nobody but the leader has ever deposited: one card says so, with the stake and the link, instead of empty tiles.
  const fresh =
    !loading &&
    (depositors
      ? !depositors.some((d) => d.role === 'depositor' && (d.putIn ?? 0) > 0)
      : history
        ? !history.holderEvents.some(
            (e) => e.kind === 'in' && e.account.toLowerCase() !== details.state.leader.toLowerCase(),
          ) && !(results?.length ?? 0)
        : stake !== null && stake >= 0.9999);

  return {
    loading,
    fresh,
    now,
    period,
    setPeriod,
    tvl,
    change,
    shown,
    flows,
    hasActivity: Boolean(activity),
    totalIn,
    totalOut,
    feeUsd,
    results,
    figures,
    holderRows,
    newDepositors,
    recent,
    stake,
    stakeUsd: stat?.leaderStakeUsd ?? null,
  };
}
