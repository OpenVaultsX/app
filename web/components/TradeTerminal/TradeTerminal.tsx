'use client';

import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import OrderBook, { type Aggregation } from '@/components/OrderBook/OrderBook';
import OrderForm from '@/components/OrderForm/OrderForm';
import { TRIGGER_MARKET_SLIPPAGE } from '@/components/OrderForm/orderMath';
import SetupLine from '@/components/VaultReadiness/SetupLine';
import PriceChart from '@/components/PriceChart/PriceChart';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import { Link } from '@/i18n/routing';
import { isLocal } from '@/lib/config/network';
import { fromQuery, mergeStates } from '@/lib/sync/status';
import { useLocalAgentOrder } from '@/lib/hooks/useLocalAgentOrder';
import { useAgentExchange } from '@/lib/hooks/useAgentExchange';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useApplyReferral } from '@/lib/hooks/useApplyReferral';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { usePlatformMarkets, useVaultLists } from '@/lib/hooks/useVaultLists';
import { OpenVault } from '@/lib/contracts';
import { canAddMarkets, terminalMarkets } from '@/lib/terminal/markets';
import { useFills } from '@/lib/hooks/useFills';
import { usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { useReleaseRestingOrders } from '@/lib/hooks/useReleaseRestingOrders';
import { sameAddress } from '@/lib/utils/address';
import { markCancelSent } from '@/lib/vaults/restingOrders';
import { formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import { useAssetCtxs, useMarketStats, useMids, type CandleInterval } from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useVault } from '@/lib/hooks/useVault';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useAddMarket } from '@/lib/hooks/useAddMarket';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { CoreOrderView, CorePositionView } from '@/lib/types/core';
import { type Market, marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { formatMultiple, formatSignedUsd, formatUsd, formatUsdValue } from '@/lib/utils/format';

import FavoritesBar from './FavoritesBar';
import MarketBar from './MarketBar';
import TraderKeyBar from '@/components/TraderKeyBar/TraderKeyBar';

import type { CloseOrder } from './ClosePositionDialog';
import CountedOrders from './CountedOrders';
import DexMargin from './DexMargin';
import TerminalAccount from './TerminalAccount';
import type { TpslLeg, TpslRequest } from './TpslDialog';
import styles from './TradeTerminal.module.scss';

const INTERVALS: readonly CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

/**
 * Full-screen trading view for a vault's HyperCore account, in the layout traders know from exchanges: market strip,
 * chart, book and tape, order form, and the account underneath. Market data comes straight from Hyperliquid;
 * orders go through the vault's API key (or the vault contract in strict mode).
 */

const TradeTerminal: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Terminal');
  const { details, user, isLoading, sync } = useVault(vault);
  const markets = useMarkets();
  const mids = useMids();
  const account = useCoreAccount(vault);
  // The shell's sync bar: the vault's contract reads; Hyperliquid's market list and the vault's account.
  useSyncReport({ hyperevm: sync, hyperliquid: mergeStates([fromQuery(markets), fromQuery(account)]) });
  const readiness = useVaultReadiness(vault, details ?? null);
  const roleSettled = useRoleSettled();
  const ts = useTranslations('Setup');
  // A fresh API vault gets the referral code on its account before its first trade (useApplyReferral): the ticket
  // waits for the attempt, half a minute at most, then opens whatever came of it.
  const referral = useApplyReferral(
    vault,
    details?.state.agent,
    readiness.steps,
    roleSettled && sameAddress(user, details?.state.leader),
  );
  const { exchange, agentAddress } = useAgentExchange(vault);
  const localOrder = useLocalAgentOrder(vault);
  const actions = useVaultActions(vault);
  const { requireAccepted } = useTermsAcceptance();
  const [market, setMarket] = useState<Market | undefined>();
  const [interval, setCandleInterval] = useState<CandleInterval>('15m');
  const [pickedPrice, setPickedPrice] = useState<{ price: number; nonce: number } | null>(null);
  const orders = usePlaceOrder(vault, details, exchange, agentAddress);
  const { traderKey } = orders;
  const leaderView = !!details && sameAddress(user, details.state.leader);
  const releases = useReleaseRestingOrders(
    vault,
    account.data?.openOrders,
    traderKey,
    leaderView && details?.state.mode === TradingMode.Strict,
    (asset, cloid) => actions.cancelOrder(asset, cloid).then(Boolean),
  );
  const fills = useFills(vault, markets.data);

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
  // Hyperliquid prices carry at most (6 − szDecimals) decimals for perps, (8 − szDecimals) for spot.
  const priceDecimals = market
    ? Math.max(0, Math.min((market.kind === 'perp' ? 6 : 8) - market.szDecimals, mid && mid >= 1000 ? 1 : 6))
    : 2;
  const sizeDecimals = market?.szDecimals ?? 2;

  // Positions re-marked at the live mark price, as Hyperliquid's app does: PnL, value, account value and free margin tick with
  // the price instead of waiting for the next account read.
  const summary = useMemo(() => {
    const data = account.data;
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
    const maxLeverage = new Map((markets.data ?? []).map((m) => [m.coin, m.maxLeverage ?? 1]));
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
  }, [account.data, ctxs, mids, markets.data]);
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

  if (!details) return <p className={styles.note}>{isLoading ? t('loading') : t('notFound')}</p>;
  const isLeader = sameAddress(user, details.state.leader);
  const strict = details.state.mode === TradingMode.Strict;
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
      : isLocal && agentAddress
        ? async (order) => {
            await localOrder.cancel(order.oid);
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
  const canAct = isLeader && orders.ready && !details.state.emergency;

  return (
    <div className={styles.terminal}>
      {/* Whose terminal this is (view-only, or "trading for") is the shell's notice bar: RouteAddress TradeRoute. */}
      {isLeader && strict ? (
        <TraderKeyBar
          traderKey={traderKey}
          hypeUsd={mids.HYPE ? Number(mids.HYPE) : null}
        />
      ) : null}
      <FavoritesBar
        markets={tradable}
        selected={market}
        onSelect={select}
      />
      <div className={styles.top}>
        <MarketBar
          markets={pickerMarkets}
          market={market}
          mids={mids}
          stats={stats}
          priceDecimals={priceDecimals}
          onSelect={select}
          adder={canAddMarkets({ isLeader, strict, emergency: details.state.emergency }) ? adder : undefined}
        />
        <Link
          href={`/vault/${vault}`}
          className={styles.vaultLink}
        >
          <span className={styles.muted}>{t('tradingFor')}</span> {details.name}
          <span className={clsx(styles.modeDot, strict && styles.modeStrict)}>{strict ? t('strict') : t('agent')}</span>
        </Link>
      </div>

      <section className={styles.chartPanel}>
        <div className={styles.chartTools}>
          {INTERVALS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={interval === value}
              className={clsx(styles.interval, interval === value && styles.intervalActive)}
              onClick={() => setCandleInterval(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className={styles.chartBody}>
          <PriceChart
            coin={market?.coin}
            interval={interval}
            fills={marketFills}
            position={chartPosition}
            orders={chartOrders}
            priceDecimals={priceDecimals}
          />
        </div>
      </section>

      <section className={styles.bookPanel}>
        <OrderBook
          coin={market?.coin ?? ''}
          mid={mid}
          aggregation={aggregation}
          onAggregation={setAggregation}
          priceDecimals={priceDecimals}
          sizeDecimals={sizeDecimals}
          onPick={pick}
        />
      </section>

      <section className={styles.orderPanel}>
        {!market ? null : !roleSettled || (isLeader && readiness.loading) ? (
          // Who is looking, and whether their vault is ready, is not known yet: hold the panel's place.
          <div
            className={styles.pendingPanel}
            aria-hidden="true"
          />
        ) : isLeader && !readiness.tradeReady ? (
          <SetupLine
            vault={vault}
            steps={readiness.steps}
            className={styles.setupLine}
          />
        ) : isLeader && referral.settling ? (
          <p
            className={styles.setupLine}
            aria-live="polite"
          >
            {ts('settingReferral')}
          </p>
        ) : (
          <OrderForm
            vault={vault}
            details={details}
            market={market}
            mid={mid}
            pickedPrice={pickedPrice}
            exchange={exchange}
            agentAddress={agentAddress}
            isLeader={isLeader}
            account={summary}
          />
        )}
        {market && market.dex ? (
          <DexMargin
            vault={vault}
            market={market}
            strict={strict}
            canMove={isLeader && !details.state.emergency}
            traderKey={strict ? traderKey : undefined}
            exchange={strict ? undefined : exchange}
            dex={dexMargin ? { value: dexMargin.accountValue, free: dexMargin.withdrawable } : undefined}
            main={summary ? { value: summary.accountValue, free: summary.withdrawable } : undefined}
            onMoved={() => account.refetch()}
          />
        ) : null}
      </section>

      <section className={styles.accountPanel}>
        {isLeader && strict ? (
          <CountedOrders
            orders={releases.counted}
            coinOf={(asset) => marketLabel(markets.data, asset)}
            keyActive={traderKey.active}
            onRelease={releases.releaseNow}
          />
        ) : null}
        <TerminalAccount
          account={summary}
          fills={fills.data}
          onClose={canAct ? closePosition : undefined}
          tpsl={
            canAct
              ? { reason: orders.capabilities.trigger ? null : orders.capabilities.reason, onConfirm: setTpsl }
              : undefined
          }
          marketOf={marketOf}
          midOf={midOf}
          strict={strict}
          priceBandBps={details.priceBandBps}
          onCancel={cancel}
          canCancel={(order) => !strict || Boolean(order.cloid)}
          onPickCoin={(coin) => {
            const next = markets.data?.find((m) => m.coin === coin);
            if (next) select(next);
          }}
        />
      </section>

      <section className={styles.summaryPanel}>
        <h2 className={styles.summaryTitle}>{t('vaultAccount')}</h2>
        <dl className={styles.summaryList}>
          <div>
            <dt>{t('accountValue')}</dt>
            <dd>{summary ? formatUsdValue(summary.accountValue) : '—'}</dd>
          </div>
          <div>
            <dt>{t('unrealizedPnl')}</dt>
            <dd className={unrealized > 0 ? styles.up : unrealized < 0 ? styles.down : undefined}>
              {summary ? formatSignedUsd(unrealized) : '—'}
            </dd>
          </div>
          <div>
            <dt>{t('marginUsed')}</dt>
            <dd>{summary ? formatUsdValue(summary.marginUsed) : '—'}</dd>
          </div>
          <div title={t('maintenanceHint')}>
            <dt>{t('maintenanceMargin')}</dt>
            <dd>{summary?.maintenanceMargin != null ? formatUsdValue(summary.maintenanceMargin) : '—'}</dd>
          </div>
          <div>
            <dt>{t('withdrawable')}</dt>
            <dd>{summary ? formatUsdValue(summary.withdrawable) : '—'}</dd>
          </div>
          <div>
            <dt>{t('accountLeverage')}</dt>
            <dd>
              {formatMultiple(summary && summary.accountValue > 0 ? summary.exposure / summary.accountValue : null)}
            </dd>
          </div>
          <div>
            <dt>{t('vaultNav')}</dt>
            <dd>{details.netAssets !== null ? formatUsd(details.netAssets) : '—'}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
};

export default TradeTerminal;
