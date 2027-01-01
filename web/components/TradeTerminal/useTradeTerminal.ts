'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import type { Aggregation } from '@/components/OrderBook/OrderBook';
import { TRIGGER_MARKET_SLIPPAGE } from '@/components/OrderForm/orderMath';
import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { fromQuery, mergeStates } from '@/lib/sync/status';
import { useAgentExchange } from '@/lib/hooks/useAgentExchange';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useApplyReferral } from '@/lib/hooks/useApplyReferral';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { usePlatformMarkets, useVaultLists } from '@/lib/hooks/useVaultLists';
import { OpenVault } from '@/lib/contracts';
import { canAddMarkets, terminalMarkets } from '@/lib/terminal/markets';
import { useLiveFills } from '@/lib/hooks/useLiveFills';
import { usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { useReleaseRestingOrders } from '@/lib/hooks/useReleaseRestingOrders';
import { sameAddress } from '@/lib/utils/address';
import { markCancelSent } from '@/lib/vaults/restingOrders';
import { formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import { useAssetCtxs, useMarketStats, useMids, type CandleInterval } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useAddMarket } from '@/lib/hooks/useAddMarket';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { CoreAccountView, CoreOrderView, CorePositionView } from '@/lib/types/core';
import { type Market, marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';

import type { CloseOrder } from './ClosePositionDialog';
import type { TpslLeg, TpslRequest } from './TpslDialog';

export const INTERVALS: readonly CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

/**
 * Positions re-marked at the live mark price, as Hyperliquid's app does: PnL, value, account value and free margin
 * tick with the price instead of waiting for the next account read.
 */
export function remarkAccount(
  data: CoreAccountView | undefined,
  markOf: (coin: string) => number,
  markets: readonly Pick<Market, 'coin' | 'maxLeverage'>[],
) {
  if (!data) return data;
  let pnlChange = 0;
  let marginChange = 0;
  const positions = data.positions.map((p) => {
    const mark = markOf(p.coin);
    if (!(mark > 0)) return p;
    const unrealizedPnl = p.size * (mark - p.entryPx);
    const margin = (Math.abs(p.size) * p.entryPx) / (p.leverage || 1);
    // The account value and free margin shown are the main dex's: a HIP-3 position moves its own dex's balance.
    if (!p.dex) {
      pnlChange += unrealizedPnl - p.unrealizedPnl;
      marginChange += (Math.abs(p.size) * mark - p.positionValue) / (p.leverage || 1);
    }
    return {
      ...p,
      markPx: mark,
      positionValue: Math.abs(p.size) * mark,
      unrealizedPnl,
      roe: margin > 0 ? unrealizedPnl / margin : p.roe,
    };
  });
  const maxLeverage = new Map(markets.map((m) => [m.coin, m.maxLeverage ?? 1]));
  // Maintenance margin is half the initial margin at the market's max leverage.
  const maintenance = positions.reduce((sum, p) => sum + p.positionValue / (2 * (maxLeverage.get(p.coin) ?? 1)), 0);
  return {
    ...data,
    positions,
    accountValue: data.accountValue + pnlChange,
    marginUsed: data.marginUsed + marginChange,
    withdrawable: Math.max(0, data.withdrawable + pnlChange - marginChange),
    exposure: positions.reduce((sum, p) => sum + p.positionValue, 0),
    maintenanceMargin: data.maintenanceMargin ?? maintenance,
  };
}

/** Hyperliquid prices carry at most (6 − szDecimals) decimals for perps, (8 − szDecimals) for spot. */
export const priceDecimalsOf = (market: Market | undefined, mid: number | null) =>
  market ? Math.max(0, Math.min((market.kind === 'perp' ? 6 : 8) - market.szDecimals, mid && mid >= 1000 ? 1 : 6)) : 2;

/**
 * The terminal's state and actions: the vault and its account, the market data around the selected market, and the
 * writes (cancel, close, TP/SL). The market streams of the book, tape and chart are read inside their panels.
 */
export function useTradeTerminal(vault: Address) {
  const t = useTranslations('Terminal');
  const { details, user, isLoading, sync } = useVaultContract(vault);
  const markets = useMarkets();
  const mids = useMids();
  const account = useCoreAccount(vault);
  // The shell's sync bar: the vault's contract reads; Hyperliquid's market list and the vault's account.
  useSyncReport({ hyperevm: sync, hyperliquid: mergeStates([fromQuery(markets), fromQuery(account)]) });
  const readiness = useVaultReadiness(vault, details ?? null);
  const roleSettled = useRoleSettled();
  // A fresh API vault gets the referral code on its account before its first trade (useApplyReferral): the ticket
  // waits for the attempt, half a minute at most, then opens whatever came of it.
  const referral = useApplyReferral(
    vault,
    details?.state.agent,
    readiness.steps,
    roleSettled && sameAddress(user, details?.state.leader),
  );
  const { exchange } = useAgentExchange(vault);
  const actions = useVaultActions(vault);
  const { requireAccepted } = useTermsAcceptance();
  const [market, setMarket] = useState<Market | undefined>();
  const [interval, setCandleInterval] = useState<CandleInterval>('15m');
  const [pickedPrice, setPickedPrice] = useState<{ price: number; nonce: number } | null>(null);
  const orders = usePlaceOrder(vault, details, exchange);
  const { traderKey } = orders;
  const leaderView = !!details && sameAddress(user, details.state.leader);
  const releases = useReleaseRestingOrders(
    vault,
    account.data?.openOrders,
    traderKey,
    leaderView && details?.state.mode === TradingMode.Strict,
    (asset, cloid) => actions.cancelOrder(asset, cloid).then(Boolean),
  );
  const fills = useLiveFills(vault);

  // Only what the vault may trade and counts in its NAV (lib/terminal/markets): a strict vault's listed markets; an API
  // vault's main perps plus the HIP-3 dexes and spot tokens it tracks. Favourites and the first pick use `tradable`; the
  // picker lists `markets`, which also has what an API vault could add, inactive until its leader adds it.
  const lists = useVaultLists(vault);
  const platform = usePlatformMarkets();
  const createdBlock = useReadContract({
    address: vault,
    abi: OpenVault.createdBlock,
    functionName: 'createdBlock',
    query: { staleTime: Infinity },
  });
  const { tradable, markets: pickerMarkets } = useMemo(
    () =>
      terminalMarkets({
        all: markets.data ?? [],
        strict: details?.state.mode === TradingMode.Strict,
        listed: details?.markets ?? [],
        trackedDexes: lists.trackedDexes,
        trackedSpots: lists.trackedSpots.map((s) => s.spotIndex),
        allowedDexes: platform.dexes,
        allowedSpots: platform.spots,
        createdBlock: createdBlock.data ?? null,
      }),
    [markets.data, details, lists.trackedDexes, lists.trackedSpots, platform.dexes, platform.spots, createdBlock.data],
  );

  // Adding a dex or token from the picker re-reads the lists, so the rows turn active once the transaction confirmed.
  const adder = useAddMarket(vault, () => lists.refetch());

  useEffect(() => {
    if (!market && tradable.length) setMarket(tradable.find((m) => m.coin === 'BTC') ?? tradable[0]);
  }, [market, tradable]);

  // The book, tape and candle streams are read inside their panels (OrderBook, PriceChart): their ticks, several a
  // second, would otherwise re-render the whole terminal, ticket included.
  const [aggregation, setAggregation] = useState<Aggregation>(null);
  const polledStats = useMarketStats(market?.coin, market?.kind);
  // The selected perp and every coin with a position, live: PnL is marked at these, as on Hyperliquid.
  const ctxs = useAssetCtxs([
    ...(market?.kind === 'perp' ? [market.coin] : []),
    ...(account.data?.positions.map((p) => p.coin) ?? []),
  ]);
  const ctx = market ? ctxs[market.coin] : undefined;
  const stats = ctx
    ? {
        markPx: ctx.markPx,
        oraclePx: ctx.oraclePx,
        prevDayPx: ctx.prevDayPx,
        dayVolume: ctx.dayVolume,
        openInterest: ctx.openInterest * ctx.markPx,
        funding: ctx.funding,
      }
    : polledStats;
  /** Mark price of a coin: the live context, else its mid. */
  const markOf = (coin: string) => ctxs[coin]?.markPx ?? Number(mids[coin]);
  // The chart's fill markers are reset whenever this array changes: one array per fills read and market, not per
  // render.
  const marketFills = useMemo(
    () => fills.data?.filter((fill) => fill.coin === market?.coin),
    [fills.data, market?.coin],
  );
  const mid = market ? (ctx?.midPx ?? (mids[market.coin] ? Number(mids[market.coin]) : null)) : null;
  const assetByCoin = useMemo(() => new Map((markets.data ?? []).map((m) => [m.coin, m.asset])), [markets.data]);
  const priceDecimals = priceDecimalsOf(market, mid);
  const sizeDecimals = market?.szDecimals ?? 2;

  const summary = useMemo(
    () => remarkAccount(account.data, markOf, markets.data ?? []),
    // markOf reads ctxs and mids.
    [account.data, ctxs, mids, markets.data],
  );
  const chartPosition = useMemo(() => {
    const p = summary?.positions.find((item) => item.coin === market?.coin);
    return p
      ? { size: p.size, entryPx: p.entryPx, unrealizedPnl: p.unrealizedPnl, liquidationPx: p.liquidationPx }
      : null;
  }, [summary, market?.coin]);
  const chartOrders = useMemo(
    () =>
      (summary?.openOrders ?? [])
        .filter((o) => o.coin === market?.coin)
        .map((o) => ({
          px: o.triggerPx ?? Number(o.limitPx),
          sz: Number(o.sz),
          isBuy: o.side === 'B',
          reduceOnly: o.reduceOnly,
          trigger: o.trigger !== null ? o.orderType : null,
        })),
    [summary?.openOrders, market?.coin],
  );
  const unrealized = summary?.positions.reduce((sum, p) => sum + p.unrealizedPnl, 0) ?? 0;

  const isLeader = sameAddress(user, details?.state.leader);
  const strict = details?.state.mode === TradingMode.Strict;
  const emergency = details?.state.emergency ?? false;
  const marketDex = market?.coin.includes(':') ? market.coin.split(':')[0] : null;
  const dexMargin = marketDex ? account.data?.dexes?.find((d) => d.dex === marketDex) : undefined;
  const select = (next: Market) => {
    setMarket(next);
    setPickedPrice(null);
    setAggregation(null);
  };
  // Tapping a price in the book fills the ticket's limit price; the same price twice must fill it twice.
  const pick = (price: number) => setPickedPrice({ price, nonce: Date.now() });

  const assetOf = (coin: string) => {
    const asset = assetByCoin.get(coin);
    if (asset === undefined) throw new Error(t('unknownMarket', { coin }));
    return asset;
  };
  // Strict vaults cancel through the contract, which only takes the client order id their orders were placed with.
  const cancelVia: ((order: CoreOrderView) => Promise<void>) | undefined = !isLeader
    ? undefined
    : strict
      ? async (order) => {
          if (!order.cloid) throw new Error(t('noCloid'));
          const cloid = BigInt(order.cloid);
          if (traderKey.active) await traderKey.send('cancelOrder', [assetOf(order.coin), cloid]);
          else if (!(await actions.cancelOrder(assetOf(order.coin), cloid)))
            throw new Error(actions.lastError() ?? t('cancelFailed'));
          // Before the release floors the order stays counted: the release goes out again once they pass.
          markCancelSent(vault, cloid);
          releases.refresh();
        }
      : exchange
        ? async (order) => {
            await exchange.cancel({ cancels: [{ a: assetOf(order.coin), o: order.oid }] });
          }
        : undefined;

  // A cancel is a write too: the signed Terms come first, whichever route it takes.
  const cancel =
    cancelVia &&
    (async (order: CoreOrderView) => {
      await requireAccepted();
      await cancelVia(order);
    });

  const marketOf = (coin: string) => markets.data?.find((m) => m.coin === coin);
  const midOf = (coin: string) => ctxs[coin]?.midPx ?? (mids[coin] ? Number(mids[coin]) : null);
  // A close from the positions table: reduce-only, a limit (GTC) at the chosen price or a market order (IOC) at the
  // worst price the dialog showed; part of the position or all of it.
  const closePosition = async (p: CorePositionView, order: CloseOrder) => {
    const target = marketOf(p.coin);
    if (!target) throw new Error(t('unknownMarket', { coin: p.coin }));
    await orders.place({
      asset: target.asset,
      isBuy: p.size < 0,
      price: order.price,
      size: order.size,
      reduceOnly: true,
      tif: order.type === 'market' ? 'Ioc' : 'Gtc',
    });
    await account.refetch();
  };
  // TP/SL for a position (API vaults: the contract has no trigger order): the legs it replaces are cancelled, the new
  // ones go in one request as reduce-only trigger orders that follow the position's size unless an amount was set.
  const setTpsl = async (p: CorePositionView, request: TpslRequest) => {
    const target = marketOf(p.coin);
    if (!target) throw new Error(t('unknownMarket', { coin: p.coin }));
    const isBuy = p.size < 0;
    const size = request.size ?? formatSize(Math.abs(p.size), target.szDecimals);
    const leg = (tpsl: 'tp' | 'sl', l: TpslLeg) => ({
      asset: target.asset,
      isBuy,
      price:
        l.limitPx ?? marketPrice(Number(l.triggerPx), isBuy, TRIGGER_MARKET_SLIPPAGE, target.szDecimals, target.kind),
      size,
      reduceOnly: true,
      tif: 'Gtc' as const,
      trigger: { px: l.triggerPx, isMarket: l.limitPx === null, tpsl },
    });
    const legs = [...(request.tp ? [leg('tp', request.tp)] : []), ...(request.sl ? [leg('sl', request.sl)] : [])];
    if (cancel) for (const old of request.replace) await cancel(old);
    await orders.placeGroup(legs, request.size ? 'normalTpsl' : 'positionTpsl');
    await account.refetch();
  };
  const canAct = isLeader && orders.ready && !emergency;

  return {
    details,
    isLoading,
    isLeader,
    strict,
    traderKey,
    hypeUsd: mids.HYPE ? Number(mids.HYPE) : null,
    tradable,
    pickerMarkets,
    market,
    mids,
    stats,
    priceDecimals,
    sizeDecimals,
    adder: canAddMarkets({ isLeader, strict, emergency }) ? adder : undefined,
    interval,
    setCandleInterval,
    marketFills,
    chartPosition,
    chartOrders,
    mid,
    aggregation,
    setAggregation,
    pickedPrice,
    exchange,
    summary,
    fills: fills.data,
    unrealized,
    readiness,
    roleSettled,
    referralSettling: referral.settling,
    // Who is looking, and whether their vault is ready, is not known yet: the ticket's place is held.
    ticketPending: !roleSettled || (isLeader && readiness.loading),
    needsSetup: isLeader && !readiness.tradeReady,
    canMoveMargin: isLeader && !emergency,
    dexMargin: dexMargin ? { value: dexMargin.accountValue, free: dexMargin.withdrawable } : undefined,
    mainMargin: summary ? { value: summary.accountValue, free: summary.withdrawable } : undefined,
    counted: releases.counted,
    coinOf: (asset: number) => marketLabel(markets.data, asset),
    releaseNow: releases.releaseNow,
    closePosition: canAct ? closePosition : undefined,
    tpsl: canAct
      ? { reason: orders.capabilities.trigger ? null : orders.capabilities.reason, onConfirm: setTpsl }
      : undefined,
    marketOf,
    midOf,
    cancel,
    canCancel: (order: CoreOrderView) => !strict || Boolean(order.cloid),
    select,
    pick,
    pickCoin: (coin: string) => {
      const next = markets.data?.find((m) => m.coin === coin);
      if (next) select(next);
    },
    refetchAccount: () => account.refetch(),
  };
}
