'use client';

import React, { useEffect, useState } from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';
import { useAssetLeverage } from '@/lib/hooks/useAssetLeverage';
import { usePlaceOrder, type Tif } from '@/lib/hooks/usePlaceOrder';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { AgentKey } from '@/lib/hyperliquid/agentKey';
import { formatPrice, formatSize } from '@/lib/hyperliquid/precision';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import MarginPills from './MarginPills';
import OrderActions from './OrderActions';
import OrderFields from './OrderFields';
import OrderNotices from './OrderNotices';
import OrderSummary from './OrderSummary';
import OrderTabs from './OrderTabs';
import { convertSize, quoteOrder, sizeAtPct, type OrderType, type SizeUnit } from './orderMath';
import styles from './OrderForm.module.scss';

/** A position the leader chose to close from the table: the form switches to it, reduce-only, opposite side. */
export type CloseRequest = { coin: string; size: number; type: OrderType; price: number | null; nonce: number };

type Props = {
  vault: Address;
  details: VaultDetails;
  market: Market;
  mid: number | null;
  pickedPrice: number | null;
  exchange: ExchangeClient | null;
  agentKey: AgentKey | null;
  isLeader: boolean;
  account: CoreAccountView | undefined;
  closeRequest?: CloseRequest | null;
};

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
  closeRequest,
}) => {
  const t = useTranslations('OrderForm');
  const orders = usePlaceOrder(vault, details, exchange, agentKey);
  const { actions, strict, withBuilder } = orders;
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [type, setType] = useState<OrderType>('market');
  const [tif, setTif] = useState<Tif>('Gtc');
  const [price, setPrice] = useState('');
  const [size, setSize] = useState('');
  const [unit, setUnit] = useState<SizeUnit>('coin');
  const [reduceOnly, setReduceOnly] = useState(false);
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

  useEffect(() => {
    if (pickedPrice !== null) {
      setType('limit');
      setPrice(formatPrice(pickedPrice, market.szDecimals, market.kind));
    }
  }, [pickedPrice, market]);

  useEffect(() => {
    if (!closeRequest || closeRequest.coin !== market.coin) return;
    setSide(closeRequest.size > 0 ? 'sell' : 'buy');
    setType(closeRequest.type);
    setUnit('coin');
    setSize(formatSize(Math.abs(closeRequest.size), market.szDecimals));
    setReduceOnly(true);
    if (closeRequest.price !== null) setPrice(formatPrice(closeRequest.price, market.szDecimals, market.kind));
    setStatus(null);
  }, [closeRequest, market]);

  const isBuy = side === 'buy';
  const lev = leverage ?? 1;
  const q = quoteOrder({
    isBuy,
    type,
    price,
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
  const orderTif: Tif = type === 'market' ? 'Ioc' : tif;

  const strictBlocked = strict && (market.kind !== 'perp' || allowed.data === false);
  const canSubmit =
    isLeader &&
    Boolean(q.limitPrice) &&
    Number(q.sizeText) > 0 &&
    !details.state.emergency &&
    !strictBlocked &&
    !q.tooLarge &&
    !q.noMargin &&
    !q.outOfBand;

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

      <OrderActions
        vault={vault}
        orders={orders}
        market={market}
        coin={coin}
        isBuy={isBuy}
        isLeader={isLeader}
        order={
          canSubmit
            ? { asset: market.asset, isBuy, price: q.limitPrice, size: q.sizeText, reduceOnly, tif: orderTif }
            : null
        }
        shortfall={q.noMargin && Number(q.sizeText) > 0 ? { need: q.marginNeeded, free: q.freeMargin ?? 0 } : null}
        onStatus={setStatus}
        onSent={() => setSize('')}
      />

      <OrderSummary
        market={market}
        type={type}
        liquidation={q.liquidation}
        notional={q.notional}
        leverage={lev}
        limitPrice={q.limitPrice}
        slippage={q.slippage}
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
        strictMax={q.strictMax}
        outOfBand={q.outOfBand}
        pending={actions.pending}
        onDeploy={() => actions.deployToCore()}
      />
    </div>
  );
};

export default OrderForm;
