'use client';

import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import OrderBook, { type Aggregation } from '@/components/OrderBook/OrderBook';
import OrderForm, { type CloseRequest } from '@/components/OrderForm/OrderForm';
import { marketSlippage } from '@/components/OrderForm/orderMath';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import PriceChart from '@/components/PriceChart/PriceChart';
import { Link } from '@/i18n/routing';
import { isLocal } from '@/lib/config/network';
import { useLocalAgentOrder } from '@/lib/hooks/useLocalAgentOrder';
import { useAgentExchange } from '@/lib/hooks/useAgentExchange';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useFills } from '@/lib/hooks/useFills';
import { usePlaceOrder } from '@/lib/hooks/usePlaceOrder';
import { useReleaseRestingOrders } from '@/lib/hooks/useReleaseRestingOrders';
import { sameAddress } from '@/lib/utils/address';
import { markCancelSent } from '@/lib/vaults/restingOrders';
import { formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import {
  useCandles,
  useAssetCtxs,
  useMarketStats,
  useMids,
  useOrderBook,
  useTrades,
  type CandleInterval,
} from '@/lib/hooks/useMarketData';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useVault } from '@/lib/hooks/useVault';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { CoreOrderView, CorePositionView } from '@/lib/types/core';
import { type Market, marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { formatMultiple, formatSignedUsd, formatUsd, formatUsdValue } from '@/lib/utils/format';

import FavoritesBar from './FavoritesBar';
import MarketBar from './MarketBar';
import DexFunds from '@/components/DexFunds/DexFunds';
import TraderKeyBar from '@/components/TraderKeyBar/TraderKeyBar';

import CountedOrders from './CountedOrders';
import TerminalAccount from './TerminalAccount';
import styles from './TradeTerminal.module.scss';

const INTERVALS: readonly CandleInterval[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

/**
 * Full-screen trading view for a vault's HyperCore account, in the layout traders know from exchanges: market strip,
 * chart, book and tape, order form, and the account underneath. Market data comes straight from Hyperliquid;
 * orders go through the vault's API key (or the vault contract in strict mode).
 */

const TradeTerminal: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Terminal');
  const { details, user, isLoading } = useVault(vault);
  const markets = useMarkets();
  const mids = useMids();
  const account = useCoreAccount(vault);
  const readiness = useVaultReadiness(vault, details ?? null);
  const { exchange, agentKey } = useAgentExchange(vault);
  const localOrder = useLocalAgentOrder(vault);
  const actions = useVaultActions(vault);
  const { requireAccepted } = useTermsAcceptance();
  const [market, setMarket] = useState<Market | undefined>();
  const [interval, setCandleInterval] = useState<CandleInterval>('15m');
  const [pickedPrice, setPickedPrice] = useState<number | null>(null);
  const [closeRequest, setCloseRequest] = useState<CloseRequest | null>(null);
  const orders = usePlaceOrder(vault, details, exchange, agentKey);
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

  // A strict vault trades only the markets listed at creation: search, favourites and the first pick show only those.
  const tradable = useMemo(() => {
    const all = markets.data ?? [];
    // HIP-3 perps only where a strict vault lists them: the terminal does not read other dexes' balances yet.
    if (details?.state.mode !== TradingMode.Strict) return all.filter((m) => !m.dex);
    const listed = new Set(details.markets);
    return all.filter((m) => listed.has(m.asset));
  }, [markets.data, details]);

  useEffect(() => {
    if (!market && tradable.length) setMarket(tradable.find((m) => m.coin === 'BTC') ?? tradable[0]);
  }, [market, tradable]);

  const [aggregation, setAggregation] = useState<Aggregation>(null);
  const book = useOrderBook(market?.coin, aggregation);
  const trades = useTrades(market?.coin);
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
  const { candles, last } = useCandles(market?.coin, interval);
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
      pnlChange += unrealizedPnl - p.unrealizedPnl;
      marginChange += (Math.abs(p.size) * mark - p.positionValue) / (p.leverage || 1);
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
        .map((o) => ({ px: Number(o.limitPx), sz: Number(o.sz), isBuy: o.side === 'B', reduceOnly: o.reduceOnly })),
    [summary?.openOrders, market?.coin],
  );
  const unrealized = summary?.positions.reduce((sum, p) => sum + p.unrealizedPnl, 0) ?? 0;

  if (!details) return <p className={styles.note}>{isLoading ? t('loading') : t('notFound')}</p>;
  const isLeader = sameAddress(user, details.state.leader);
  const strict = details.state.mode === TradingMode.Strict;
  const select = (next: Market) => {
    setMarket(next);
    setPickedPrice(null);
    setAggregation(null);
  };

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
      : isLocal && agentKey
        ? async (order) => {
            await localOrder.cancel(agentKey, order.oid);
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
  // Whole position, reduce-only IOC within the usual slippage of the mid (strict vaults: within their price band).
  const marketClose = async (p: CorePositionView) => {
    const target = marketOf(p.coin);
    const px = ctxs[p.coin]?.midPx ?? Number(mids[p.coin] ?? p.markPx);
    if (!target || !(px > 0)) throw new Error(t('unknownMarket', { coin: p.coin }));
    const slippage = marketSlippage(strict, details.priceBandBps);
    await orders.place({
      asset: target.asset,
      isBuy: p.size < 0,
      price: marketPrice(px, p.size < 0, slippage, target.szDecimals, target.kind),
      size: formatSize(Math.abs(p.size), target.szDecimals),
      reduceOnly: true,
      tif: 'Ioc',
    });
    await account.refetch();
  };
  const limitClose = (p: CorePositionView) => {
    const target = marketOf(p.coin);
    if (!target) return;
    select(target);
    setCloseRequest({
      coin: p.coin,
      size: p.size,
      type: 'limit',
      price: ctxs[p.coin]?.midPx ?? Number(mids[p.coin] ?? p.markPx),
      nonce: Date.now(),
    });
  };

  return (
    <div className={styles.terminal}>
      {!isLeader ? (
        <div className={styles.viewOnly}>
          <span>{t('viewOnly', { name: details.name })}</span>
          <Link href={`/vault/${vault}`}>{t('backToVault')}</Link>
        </div>
      ) : null}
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
          markets={tradable}
          market={market}
          mids={mids}
          stats={stats}
          priceDecimals={priceDecimals}
          onSelect={select}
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
            candles={candles}
            last={last}
            fills={fills.data?.filter((fill) => fill.coin === market?.coin)}
            position={chartPosition}
            orders={chartOrders}
            priceDecimals={priceDecimals}
          />
        </div>
      </section>

      <section className={styles.bookPanel}>
        <OrderBook
          book={book}
          coin={market?.coin ?? ''}
          mid={mid}
          aggregation={aggregation}
          onAggregation={setAggregation}
          trades={trades}
          priceDecimals={priceDecimals}
          sizeDecimals={sizeDecimals}
          onPick={setPickedPrice}
        />
      </section>

      <section className={styles.orderPanel}>
        {!market ? null : isLeader && !readiness.ready ? (
          <VaultReadiness
            vault={vault}
            details={details}
            steps={readiness.steps}
            isLeader={isLeader}
          />
        ) : (
          <OrderForm
            vault={vault}
            details={details}
            market={market}
            mid={mid}
            pickedPrice={pickedPrice}
            exchange={exchange}
            agentKey={agentKey}
            isLeader={isLeader}
            account={summary}
            closeRequest={closeRequest}
          />
        )}
        {market && market.dex && strict && isLeader ? (
          <DexFunds
            vault={vault}
            market={market}
            traderKey={traderKey}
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
          onMarketClose={isLeader && orders.ready && !details.state.emergency ? marketClose : undefined}
          onLimitClose={isLeader && orders.ready && !details.state.emergency ? limitClose : undefined}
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
