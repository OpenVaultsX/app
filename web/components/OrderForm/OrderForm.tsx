'use client';

import React, { useEffect, useState } from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';
import { useAssetLeverage } from '@/lib/hooks/useAssetLeverage';
import { usePlaceOrder, type OrderRequest, type Tif } from '@/lib/hooks/usePlaceOrder';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { AgentKey } from '@/lib/hyperliquid/agentKey';
import { formatPrice, formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import MarginPills from './MarginPills';
import OrderActions, { type TicketRequest } from './OrderActions';
import OrderFields, { type ScaleFields, type TwapFields } from './OrderFields';
import OrderNotices from './OrderNotices';
import OrderSummary from './OrderSummary';
import OrderTabs from './OrderTabs';
import TpslFields, { EMPTY_TPSL, readTpsl, type TpslState } from './TpslFields';
import {
  clampTwapMinutes,
  convertSize,
  fillsAtMarket,
  isTriggerType,
  MIN_ORDER_USD,
  PRO_TYPES,
  quoteOrder,
  scaleOrders,
  sizeAtPct,
  tpslOf,
  tpslOnRightSide,
  TRIGGER_MARKET_SLIPPAGE,
  TWAP_MINUTES,
  type OrderType,
} from './orderMath';
import styles from './OrderForm.module.scss';

type Props = {
  vault: Address;
  details: VaultDetails;
  market: Market;
  mid: number | null;
  /** A price tapped in the order book, with a nonce so the same price fills the field again. */
  pickedPrice: { price: number; nonce: number } | null;
  exchange: ExchangeClient | null;
  agentKey: AgentKey | null;
  isLeader: boolean;
  account: CoreAccountView | undefined;
};

const TPSL_CLASSES = { field: styles.field, pair: styles.pair, action: styles.fieldAction, warning: styles.warning };

const OrderForm: React.FC<Props> = ({
  vault,
  details,
  market,
  mid,
  pickedPrice,
  exchange,
  agentKey,
  isLeader,
  account,
}) => {
  const t = useTranslations('OrderForm');
  const orders = usePlaceOrder(vault, details, exchange, agentKey);
  const { actions, strict, withBuilder, capabilities } = orders;
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [type, setType] = useState<OrderType>('market');
  const [tif, setTif] = useState<Tif>('Gtc');
  const [price, setPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [size, setSize] = useState('');
  const [unit, setUnit] = useState<SizeUnit>('coin');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [scale, setScale] = useState<ScaleFields>({ start: '', end: '', count: '5', skew: '1' });
  const [twap, setTwap] = useState<TwapFields>({ minutes: '30', randomize: false });
  const [tpslOn, setTpslOn] = useState(false);
  const [tpsl, setTpsl] = useState<TpslState>(EMPTY_TPSL);
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const assetLeverage = useAssetLeverage(vault, market);
  const position = account?.positions.find((p) => p.coin === market.coin);
  const leverage = assetLeverage.data?.value ?? position?.leverage ?? null;

  const allowed = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'isMarket',
    args: [market.asset],
    query: { enabled: strict },
  });

  // A price tapped in the book goes into the price field of the current type (the limit price of a limit type, the
  // trigger of a market trigger), switching a market order to a limit as Hyperliquid does.
  useEffect(() => {
    if (!pickedPrice) return;
    const text = formatPrice(pickedPrice.price, market.szDecimals, market.kind);
    setType((current) => (current === 'market' ? 'limit' : current));
    setPrice(text);
  }, [pickedPrice, market]);

  // A route that only sends limit orders (public vault, devnet) drops back to Market when the vault changes.
  useEffect(() => {
    if (!capabilities.trigger && PRO_TYPES.includes(type)) setType('market');
    if (!capabilities.trigger) setTpslOn(false);
  }, [capabilities.trigger, type]);

  const isBuy = side === 'buy';
  const lev = leverage ?? 1;
  const scaleStart = Number(scale.start);
  const scaleEnd = Number(scale.end);
  const q = quoteOrder({
    isBuy,
    type,
    // A scale ladder is sized and margined at its average price.
    price: type === 'scale' ? (scaleStart > 0 && scaleEnd > 0 ? String((scaleStart + scaleEnd) / 2) : '') : price,
    triggerPrice,
    size,
    unit,
    reduceOnly,
    mid,
    market,
    strict,
    limits: details,
    leverage: lev,
    account,
  });
  const rungs =
    type === 'scale'
      ? scaleOrders({
          start: scaleStart,
          end: scaleEnd,
          count: Number(scale.count),
          skew: Number(scale.skew),
          totalCoins: q.coins,
          szDecimals: market.szDecimals,
          kind: market.kind,
        })
      : [];
  const rungTooSmall = rungs.some((r) => Number(r.price) * Number(r.size) < MIN_ORDER_USD);
  const twapMinutes = Number(twap.minutes);
  const twapOk = twapMinutes >= TWAP_MINUTES.min && twapMinutes <= TWAP_MINUTES.max;

  // TP/SL on entry (API vaults, perps, an opening market or limit order): the legs are reduce-only trigger orders
  // of the order's size, grouped with it; the gain is counted from the order price.
  const tpslAllowed =
    capabilities.trigger && market.kind === 'perp' && (type === 'market' || type === 'limit') && !reduceOnly;
  const entryPx = type === 'limit' ? Number(q.limitPrice) : (mid ?? 0);
  const legs = readTpsl(tpsl, mid ?? 0, isBuy);
  const tpslBlocked = tpslOn && tpslAllowed && (legs.tpWrong || legs.slWrong);
  // A stop or take-profit on the wrong side of the mid fires as soon as it is placed: said, not blocked.
  const triggerPx = Number(q.triggerPx);
  const triggerFiresNow =
    isTriggerType(type) && mid !== null && triggerPx > 0 && !tpslOnRightSide(tpslOf(type), mid, triggerPx, !isBuy);

  const strictBlocked = strict && (market.kind !== 'perp' || allowed.data === false);
  const sized = Number(q.sizeText) > 0;
  const canSubmit =
    isLeader &&
    sized &&
    !details.state.emergency &&
    !strictBlocked &&
    !q.tooLarge &&
    !q.noMargin &&
    !q.outOfBand &&
    !tpslBlocked &&
    (type === 'scale'
      ? rungs.length >= 2 && !rungTooSmall
      : type === 'twap'
        ? twapOk && !q.tooSmall
        : Boolean(q.limitPrice) && !q.tooSmall && (!isTriggerType(type) || Boolean(q.triggerPx)));

  const request = ((): TicketRequest | null => {
    if (!canSubmit) return null;
    const asset = market.asset;
    if (type === 'twap') {
      return {
        kind: 'twap',
        twap: {
          asset,
          isBuy,
          size: q.sizeText,
          reduceOnly,
          minutes: clampTwapMinutes(twapMinutes),
          randomize: twap.randomize,
        },
      };
    }
    if (type === 'scale') {
      return {
        kind: 'orders',
        orders: rungs.map((r) => ({ asset, isBuy, price: r.price, size: r.size, reduceOnly, tif })),
        grouping: 'na',
      };
    }
    const main: OrderRequest = {
      asset,
      isBuy,
      price: q.limitPrice,
      size: q.sizeText,
      reduceOnly,
      tif: type === 'market' ? 'Ioc' : type === 'limit' ? tif : 'Gtc',
      ...(isTriggerType(type)
        ? { trigger: { px: q.triggerPx, isMarket: fillsAtMarket(type), tpsl: tpslOf(type) } }
        : {}),
    };
    if (!tpslOn || !tpslAllowed || (legs.tp === null && legs.sl === null)) {
      return { kind: 'orders', orders: [main], grouping: 'na' };
    }
    const leg = (kind: 'tp' | 'sl', px: number): OrderRequest => ({
      asset,
      isBuy: !isBuy,
      price: marketPrice(px, !isBuy, TRIGGER_MARKET_SLIPPAGE, market.szDecimals, market.kind),
      size: q.sizeText,
      reduceOnly: true,
      tif: 'Gtc',
      trigger: { px: formatPrice(px, market.szDecimals, market.kind), isMarket: true, tpsl: kind },
    });
    return {
      kind: 'orders',
      orders: [
        main,
        ...(legs.tp !== null ? [leg('tp', legs.tp)] : []),
        ...(legs.sl !== null ? [leg('sl', legs.sl)] : []),
      ],
      grouping: 'normalTpsl',
    };
  })();

  const setPct = (value: number) => {
    const next = sizeAtPct(value, q.available, q.pricing, unit, market.szDecimals);
    if (next !== null) setSize(next);
  };
  const switchUnit = (next: SizeUnit) => {
    if (next === unit) return;
    if (size && q.pricing > 0) setSize(convertSize(q.coins, q.pricing, next, market.szDecimals));
    setUnit(next);
  };
  const coin = market.label.split(/[-/]/)[0];

  return (
    <div className={styles.form}>
      {market.kind === 'perp' ? (
        <MarginPills
          coin={coin}
          leverage={leverage}
          maxLeverage={market.maxLeverage ?? 1}
          strict={strict}
          isLeader={isLeader}
          ready={orders.ready}
          emergency={details.state.emergency}
          onConfirm={async (next) => {
            await orders.setLeverage(market.asset, next);
            await assetLeverage.refetch();
            setStatus({ tone: 'ok', text: t('leverageSet', { leverage: next }) });
          }}
        />
      ) : null}

      <OrderTabs
        type={type}
        onType={setType}
        isBuy={isBuy}
        onSide={setSide}
        perp={market.kind === 'perp'}
        pro={capabilities.trigger}
      />

      <dl className={styles.facts}>
        <div>
          <dt>{t('available')}</dt>
          <dd>{q.freeMargin !== null ? formatUsdValue(q.freeMargin) : '—'}</dd>
        </div>
        <div>
          <dt>{t('position')}</dt>
          <dd className={q.held > 0 ? styles.up : q.held < 0 ? styles.down : undefined}>
            {formatSize(q.held, market.szDecimals)} {coin}
          </dd>
        </div>
      </dl>

      <OrderFields
        type={type}
        price={price}
        onPrice={setPrice}
        onMid={mid !== null ? () => setPrice(formatPrice(mid, market.szDecimals, market.kind)) : null}
        triggerPrice={triggerPrice}
        onTriggerPrice={setTriggerPrice}
        scale={scale}
        onScale={(patch) => setScale((current) => ({ ...current, ...patch }))}
        twap={twap}
        onTwap={(patch) => setTwap((current) => ({ ...current, ...patch }))}
        size={size}
        onSize={setSize}
        unit={unit}
        onUnit={switchUnit}
        coin={coin}
        pct={q.pct}
        onPct={setPct}
        reduceOnly={reduceOnly}
        onReduceOnly={setReduceOnly}
        tif={tif}
        onTif={setTif}
      />
      {triggerFiresNow ? <p className={styles.warning}>{t('triggerFiresNow')}</p> : null}

      {tpslAllowed ? (
        <div className={tpslOn ? styles.tpsl : undefined}>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={tpslOn}
              onChange={(event) => setTpslOn(event.target.checked)}
            />
            {t('tpslOnEntry')}
          </label>
          {tpslOn ? (
            <TpslFields
              value={tpsl}
              onChange={setTpsl}
              entry={entryPx}
              isLong={isBuy}
              coins={Number(q.sizeText) || 0}
              reference={mid ?? 0}
              market={market}
              limits={false}
              classes={TPSL_CLASSES}
            />
          ) : null}
        </div>
      ) : null}

      <OrderActions
        vault={vault}
        orders={orders}
        market={market}
        coin={coin}
        isBuy={isBuy}
        isLeader={isLeader}
        request={request}
        shortfall={q.noMargin && sized ? { need: q.marginNeeded, free: q.freeMargin ?? 0 } : null}
        onStatus={setStatus}
        onSent={() => {
          setSize('');
          setTpsl(EMPTY_TPSL);
        }}
      />

      <OrderSummary
        market={market}
        type={type}
        liquidation={q.liquidation}
        notional={q.notional}
        leverage={lev}
        limitPrice={q.limitPrice}
        triggerPx={q.triggerPx}
        slippage={isTriggerType(type) ? TRIGGER_MARKET_SLIPPAGE : q.slippage}
        rungs={rungs}
        twapMinutes={twapOk ? twapMinutes : 0}
        withBuilder={withBuilder && !strict}
      />

      <OrderNotices
        status={status}
        details={details}
        isLeader={isLeader}
        strict={strict}
        hasAgentKey={Boolean(agentKey)}
        hasExchange={Boolean(exchange)}
        strictBlocked={strictBlocked}
        tooLarge={q.tooLarge}
        tooSmall={type === 'scale' ? rungTooSmall : q.tooSmall}
        capabilityNote={capabilities.reason}
        strictMax={q.strictMax}
        outOfBand={q.outOfBand}
        pending={actions.pending}
        onDeploy={() => actions.deployToCore()}
      />
    </div>
  );
};

export default OrderForm;
