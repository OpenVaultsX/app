'use client';

import { useState } from 'react';
import { parseEventLogs, type Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useStopReason } from '@/lib/hooks/useStopReason';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { txFlow } from '@/lib/txStatus';
import { formatUsd } from '@/lib/utils/format';
import { DISTRIBUTE_BATCH, emergencyBandBps, EMERGENCY_STEP_S, MIN_ROUND_USDC } from '@/lib/vaults/math';
import { stopReasonKey } from '@/lib/vaults/stopReason';

/** Where the distribution of a stopped vault stands, from its reads. */
export function distributionPhase(read: {
  paidPerShare: bigint;
  paidHolders: number;
  holders: number;
  idle: bigint;
}): 'distributed' | 'distributing' | 'ready' {
  const { paidPerShare, paidHolders, holders, idle } = read;
  // A round has gone through every holder, and less than a new round's minimum (10 USDC) has arrived since.
  if (paidPerShare > 0n && paidHolders >= holders && idle < MIN_ROUND_USDC) return 'distributed';
  return paidPerShare > 0n && paidHolders < holders ? 'distributing' : 'ready';
}

/** A stopped vault: what is still open, the next close step, the distribution and the calls anyone can make. */
export function useEmergencyPanel(vault: Address) {
  // The panel shows only on a stopped vault; why it stopped names the badge ("Stopped" until the chain answers).
  const reason = stopReasonKey(useStopReason(vault));
  const actions = useVaultActions(vault);
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const openMarkets = useOpenMarkets(vault);
  const now = useNow(1_000);
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.emergencyAt, functionName: 'emergencyAt' },
      { address: vault, abi: OpenVault.lastEmergencyCloseAt, functionName: 'lastEmergencyCloseAt' },
      { address: vault, abi: OpenVault.paidPerShare, functionName: 'paidPerShare' },
      { address: vault, abi: OpenVault.distributeCursor, functionName: 'distributeCursor' },
      { address: vault, abi: OpenVault.holderCount, functionName: 'holderCount' },
      { address: vault, abi: OpenVault.idleAssets, functionName: 'idleAssets' },
    ],
    query: { refetchInterval: 5_000 },
  });
  const stoppedAt = Number(reads.data?.[0]?.result ?? 0n);
  const lastStep = Number(reads.data?.[1]?.result ?? 0n);
  const paidPerShare = reads.data?.[2]?.result ?? 0n;
  const paidHolders = Number(reads.data?.[3]?.result ?? 0n);
  const holders = Number(reads.data?.[4]?.result ?? 0n);
  const idle = reads.data?.[5]?.result ?? 0n;
  const positions = account.data?.positions ?? [];
  const orders = account.data?.openOrders ?? [];
  // Coins the page could not match to a market, so it could not send their order: said instead of skipped.
  const [missing, setMissing] = useState<string[]>([]);

  const cancelAll = async () => {
    const found = orders.flatMap((order) => {
      const market = markets.data?.find((m) => m.coin === order.coin);
      return market ? [{ asset: market.asset, oid: order.oid }] : [];
    });
    setMissing([...new Set(orders.filter((o) => !markets.data?.some((m) => m.coin === o.coin)).map((o) => o.coin))]);
    txFlow.start(found.length);
    for (const { asset, oid } of found) {
      if (!(await actions.emergencyCancel(asset, BigInt(oid)))) break;
    }
  };

  const closeRest = () => {
    txFlow.start(1);
    void actions.emergencyClose(openMarkets);
  };

  // A call that only asked Hyperliquid for USDC pays nobody: the USDC lands a block later, for the next call.
  const [fundsComing, setFundsComing] = useState(false);
  const distribute = async () => {
    txFlow.start(1);
    setFundsComing(false);
    const receipt = await actions.distribute(DISTRIBUTE_BATCH);
    if (!receipt) return;
    const events = parseEventLogs({
      abi: [...OpenVault.Distributed, ...OpenVault.DistributionRound, ...OpenVault.CoreFundsRequested],
      logs: receipt.logs,
      eventName: ['Distributed', 'DistributionRound', 'CoreFundsRequested'],
    });
    const paid = events.some((e) => e.eventName !== 'CoreFundsRequested');
    const asked = events.some((e) => e.eventName === 'CoreFundsRequested' && e.args.usd > 0n);
    setFundsComing(!paid && asked);
  };

  return {
    reason,
    pending: actions.pending,
    error: actions.error,
    positions,
    orders,
    exposure: positions.reduce((sum, p) => sum + p.positionValue, 0),
    nextStepIn: lastStep === 0 ? 0 : Math.max(0, lastStep + EMERGENCY_STEP_S - now),
    bandBps: emergencyBandBps(now - stoppedAt),
    canClose: openMarkets.length > 0,
    marketsKnown: Boolean(markets.data),
    phase: distributionPhase({ paidPerShare, paidHolders, holders, idle }),
    paidHolders,
    holders,
    perShare: formatUsd(paidPerShare / 10n ** 12n),
    fundsComing,
    missing,
    closeRest,
    distribute: () => void distribute(),
    cancelAll,
  };
}
