'use client';

import React from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { VaultContract } from '@/lib/vaults/contract';
import { formatSize } from '@/lib/hyperliquid/precision';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import MarginPills from './MarginPills';
import OrderActions from './OrderActions';
import OrderFields from './OrderFields';
import OrderNotices from './OrderNotices';
import OrderSummary from './OrderSummary';
import OrderTabs from './OrderTabs';
import TpslFields from './TpslFields';
import { isTriggerType, TRIGGER_MARKET_SLIPPAGE } from './orderMath';
import styles from './OrderForm.module.scss';
import { useOrderForm } from './useOrderForm';

type Props = {
  vault: Address;
  details: VaultContract;
  market: Market;
  mid: number | null;
  /** A price tapped in the order book, with a nonce so the same price fills the field again. */
  pickedPrice: { price: number; nonce: number } | null;
  exchange: ExchangeClient | null;
  isLeader: boolean;
  account: CoreAccountView | undefined;
};

const TPSL_CLASSES = { field: styles.field, pair: styles.pair, action: styles.fieldAction, warning: styles.warning };

const OrderForm: React.FC<Props> = ({
  vault,
  details,
  market,
  mid: liveMid,
  pickedPrice,
  exchange,
  isLeader,
  account: liveAccount,
}) => {
  const t = useTranslations('OrderForm');
  const vm = useOrderForm({
    vault,
    details,
    market,
    mid: liveMid,
    pickedPrice,
    exchange,
    isLeader,
    account: liveAccount,
  });
  const { q, type, isBuy, coin, strict, capabilities, mid, rungs, sized } = vm;
  // What the order does to the position, in the leader's words: the side held, the size sent, what is left.
  const effectLine = (() => {
    if (!q.effect || market.kind !== 'perp') return '—';
    const heldSide = t(q.held > 0 ? 'long' : 'short');
    const orderSide = t(isBuy ? 'long' : 'short');
    const show = (coins: number) => formatSize(coins, market.szDecimals);
    switch (q.effect) {
      case 'open':
        return t('effect.open', { side: orderSide, size: q.sizeText, coin });
      case 'add':
        return t('effect.add', { side: heldSide, size: q.sizeText, coin });
      case 'reduce':
        return t('effect.reduce', {
          side: heldSide,
          size: show(q.closing),
          left: show(Math.abs(q.held) - q.closing),
          coin,
        });
      case 'close':
        return t('effect.close', { side: heldSide, size: show(q.closing), coin });
      case 'flip':
        return t('effect.flip', { side: heldSide, other: orderSide, size: show(q.opening), coin });
    }
  })();

  return (
    <div className={styles.form}>
      {market.kind === 'perp' ? (
        <MarginPills
          coin={coin}
          leverage={vm.leverage}
          maxLeverage={market.maxLeverage ?? 1}
          strict={strict}
          isLeader={isLeader}
          ready={vm.orders.ready}
          emergency={details.state.emergency}
          onConfirm={async (next) => {
            await vm.setLeverage(next);
            vm.setStatus({ tone: 'ok', text: t('leverageSet', { leverage: next }) });
          }}
        />
      ) : null}

      <OrderTabs
        type={type}
        onType={vm.chooseType}
        isBuy={isBuy}
        onSide={vm.switchSide}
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
        {market.kind === 'perp' ? (
          <div>
            <dt>{t('orderEffect')}</dt>
            <dd className={styles.effect}>{effectLine}</dd>
          </div>
        ) : null}
      </dl>

      <OrderFields
        type={type}
        price={vm.price}
        onPrice={vm.setPrice}
        onMid={vm.fillMid}
        triggerPrice={vm.triggerPrice}
        onTriggerPrice={vm.setTriggerPrice}
        scale={vm.scale}
        onScale={vm.patchScale}
        twap={vm.twap}
        onTwap={vm.patchTwap}
        size={vm.size}
        onSize={vm.typeSize}
        unit={vm.unit}
        onUnit={vm.switchUnit}
        coin={coin}
        pct={vm.pct}
        onPct={vm.setPct}
        reduceOnly={vm.reduceOnly}
        onReduceOnly={vm.setReduceOnly}
        tif={vm.tif}
        onTif={vm.setTif}
      />
      {vm.triggerFiresNow ? <p className={styles.warning}>{t('triggerFiresNow')}</p> : null}

      {vm.tpslAllowed ? (
        <div className={vm.tpslOn ? styles.tpsl : undefined}>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={vm.tpslOn}
              onChange={(event) => vm.setTpslOn(event.target.checked)}
            />
            {t('tpslOnEntry')}
          </label>
          {vm.tpslOn ? (
            <TpslFields
              value={vm.tpsl}
              onChange={vm.setTpsl}
              entry={vm.entryPx}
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
        orders={vm.orders}
        market={market}
        coin={coin}
        isBuy={isBuy}
        isLeader={isLeader}
        request={vm.request}
        shortfall={q.noMargin && sized ? { need: q.marginNeeded, free: q.freeMargin ?? 0 } : null}
        onStatus={vm.setStatus}
        onSent={vm.sent}
      />

      <OrderSummary
        market={market}
        type={type}
        liquidation={q.liquidation}
        notional={q.notional}
        leverage={vm.lev}
        limitPrice={q.limitPrice}
        triggerPx={q.triggerPx}
        slippage={isTriggerType(type) ? TRIGGER_MARKET_SLIPPAGE : q.slippage}
        rungs={rungs}
        twapMinutes={vm.twapOk ? vm.twapMinutes : 0}
        withBuilder={vm.withBuilder && !strict}
      />

      <OrderNotices
        vault={vault}
        status={vm.status}
        details={details}
        isLeader={isLeader}
        strict={strict}
        hasExchange={Boolean(exchange)}
        strictBlocked={vm.strictBlocked}
        tooLarge={q.tooLarge}
        tooSmall={type === 'scale' ? vm.rungTooSmall : q.tooSmall}
        nothingToReduce={q.nothingToReduce && isLeader ? coin : null}
        capabilityNote={capabilities.reason}
        strictMax={q.strictMax}
        outOfBand={q.outOfBand}
        pending={vm.actions.pending}
        onDeploy={() => vm.actions.deployToCore()}
      />
    </div>
  );
};

export default OrderForm;
