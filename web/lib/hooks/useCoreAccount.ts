'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';

import { deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { localAccountView } from '@/lib/hyperliquid/localAccount';
import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';
import type { CoreAccountView } from '@/lib/types/core';

/**
 * The vault's HyperCore account: perp positions, margin, spot balances and open orders. `live` reads Hyperliquid even
 * on the devnet (native Hyperliquid vaults exist only there).
 */
export function useCoreAccount(account: Address | undefined, live = false) {
  const config = useConfig();
  const queryClient = useQueryClient();
  const local = isLocal && !live;
  const queryKey = ['core-account', account, local];

  // Hyperliquid: one snapshot, then the account's WebSocket streams (positions and margin, open orders, spot
  // balances) write straight into the cached view, so the terminal moves when Hyperliquid's own app does.
  useEffect(() => {
    if (local || !account) return;
    const key = ['core-account', account, false];
    const patch = (part: Partial<CoreAccountView>) =>
      queryClient.setQueryData<CoreAccountView>(key, (current) => (current ? { ...current, ...part } : current));
    const subs = getSubscriptionClient();
    let cancelled = false;
    const stops: (() => Promise<void>)[] = [];
    const keep = (sub: Promise<{ unsubscribe: () => Promise<void> }>) =>
      sub
        .then((s) => (cancelled ? void s.unsubscribe() : void stops.push(() => s.unsubscribe())))
        .catch(() => undefined);
    keep(subs.clearinghouseState({ user: account }, (event) => patch(perpsView(event.clearinghouseState))));
    keep(subs.openOrders({ user: account }, (event) => patch({ openOrders: ordersView(event.orders) })));
    keep(subs.spotState({ user: account }, (event) => patch({ spot: spotView(event.spotState) })));
    return () => {
      cancelled = true;
      stops.forEach((stop) => void stop());
    };
  }, [account, local, queryClient]);

  return useQuery({
    queryKey,
    enabled: Boolean(account),
    // The devnet has no streams: read the simulator every second. On Hyperliquid the streams do the work and this
    // is only a safety net.
    refetchInterval: local ? 1_000 : 30_000,
    queryFn: () => (local ? readLocal(config, account as Address) : readHyperliquid(account as Address)),
  });
}

type Info = ReturnType<typeof getInfoClient>;
type PerpsState = Awaited<ReturnType<Info['clearinghouseState']>>;
type SpotState = Awaited<ReturnType<Info['spotClearinghouseState']>>;
type OpenOrders = Awaited<ReturnType<Info['frontendOpenOrders']>>;

async function readHyperliquid(user: Address): Promise<CoreAccountView> {
  const info = getInfoClient();
  const [perps, spot, openOrders] = await Promise.all([
    info.clearinghouseState({ user }),
    info.spotClearinghouseState({ user }),
    info.frontendOpenOrders({ user }),
  ]);
  return { ...perpsView(perps), openOrders: ordersView(openOrders), spot: spotView(spot) };
}

function perpsView(perps: PerpsState): Omit<CoreAccountView, 'openOrders' | 'spot'> {
  return {
    accountValue: Number(perps.marginSummary.accountValue),
    marginUsed: Number(perps.marginSummary.totalMarginUsed),
    withdrawable: Number(perps.withdrawable),
    exposure: Number(perps.marginSummary.totalNtlPos),
    maintenanceMargin: Number(perps.crossMaintenanceMarginUsed),
    positions: perps.assetPositions
      .filter((p) => Number(p.position.szi) !== 0)
      .map(({ position }) => ({
        coin: position.coin,
        size: Number(position.szi),
        entryPx: Number(position.entryPx),
        positionValue: Number(position.positionValue),
        unrealizedPnl: Number(position.unrealizedPnl),
        liquidationPx: position.liquidationPx === null ? null : Number(position.liquidationPx),
        leverage: position.leverage.value,
        leverageType: position.leverage.type === 'isolated' ? ('isolated' as const) : ('cross' as const),
        markPx: Number(position.positionValue) / Math.abs(Number(position.szi)),
        roe: Number(position.returnOnEquity),
        // Hyperliquid reports funding paid as positive.
        funding: -Number(position.cumFunding.sinceOpen),
      })),
  };
}

function ordersView(openOrders: OpenOrders): CoreAccountView['openOrders'] {
  return openOrders.map((order) => ({
    oid: order.oid,
    coin: order.coin,
    side: order.side,
    limitPx: order.limitPx,
    sz: order.sz,
    orderType: order.orderType,
    origSz: order.origSz,
    reduceOnly: order.reduceOnly,
    timestamp: order.timestamp,
    trigger: order.isTrigger ? order.triggerCondition : null,
    cloid: order.cloid,
  }));
}

function spotView(spot: SpotState): CoreAccountView['spot'] {
  return spot.balances
    .filter((b) => Number(b.total) !== 0)
    .map((b) => ({ coin: b.coin, total: Number(b.total), entryNtl: Number(b.entryNtl) }));
}

/** Devnet: the simulated HyperCore (LocalCore) answers the same questions on-chain. Amounts are 6-decimal USD. */
async function readLocal(config: ReturnType<typeof useConfig>, user: Address): Promise<CoreAccountView> {
  const core = deployment?.localCore;
  if (!core) throw new Error('LocalCore is not deployed');
  const [view, orders] = await Promise.all([
    readContract(config, { address: core, abi: localCoreAbi, functionName: 'account', args: [user] }),
    readContract(config, { address: core, abi: localCoreAbi, functionName: 'openOrdersOf', args: [user] }),
  ]);
  return localAccountView(view, orders);
}
