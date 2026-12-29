'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { displayPrice } from '@/lib/hyperliquid/precision';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';
import { HL_MAKER_FEE_PCT, HL_TAKER_FEE_PCT } from '@/lib/vaults/math';

import { fillsAtMarket, isTriggerType, type OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

type Props = {
  market: Market;
  type: OrderType;
  liquidation: number | null;
  notional: number;
  leverage: number;
  limitPrice: string;
  /** Rounded trigger price of a stop or take-profit order. */
  triggerPx: string;
  slippage: number;
  /** Scale: the rungs that will be sent. */
  rungs: { price: string; size: string }[];
  /** TWAP: running time in minutes. */
  twapMinutes: number;
  /** The builder fee is added to the fee line, at `builderFeeRate` (tenths of a basis point: the vault's builder). */
  withBuilder: boolean;
  builderFeeRate: number;
};

/** The order's liquidation estimate, value, margin, slippage and fees; the trigger, ladder or runtime of a Pro type. */
const OrderSummary: React.FC<Props> = ({
  market,
  type,
  liquidation,
  notional,
  leverage,
  limitPrice,
  triggerPx,
  slippage,
  rungs,
  twapMinutes,
  withBuilder,
  builderFeeRate,
}) => {
  const t = useTranslations('OrderForm');
  const feeLine = `${HL_TAKER_FEE_PCT}% / ${HL_MAKER_FEE_PCT}%`;
  const show = (price: string) => (price ? displayPrice(Number(price), market.szDecimals, market.kind) : '—');

  return (
    <dl className={styles.summary}>
      {market.kind === 'perp' ? (
        <div title={t('liquidationHint')}>
          <dt>{t('liquidation')}</dt>
          <dd>{liquidation !== null ? displayPrice(liquidation, market.szDecimals, market.kind) : '—'}</dd>
        </div>
      ) : null}
      {isTriggerType(type) ? (
        <div title={t('triggerHint')}>
          <dt>{t('triggerPrice')}</dt>
          <dd>{show(triggerPx)}</dd>
        </div>
      ) : null}
      {type === 'scale' ? (
        <div>
          <dt>{t('scaleLadder')}</dt>
          <dd>
            {rungs.length
              ? t('scaleLadderValue', {
                  count: rungs.length,
                  start: show(rungs[0].price),
                  end: show(rungs[rungs.length - 1].price),
                })
              : '—'}
          </dd>
        </div>
      ) : null}
      {type === 'twap' ? (
        <div title={t('twapHint')}>
          <dt>{t('runtime')}</dt>
          <dd>{twapMinutes ? t('runtimeValue', { minutes: twapMinutes }) : '—'}</dd>
        </div>
      ) : null}
      <div>
        <dt>{t('orderValue')}</dt>
        <dd>{notional > 0 ? formatUsdValue(notional) : '—'}</dd>
      </div>
      <div>
        <dt>{t('marginRequired')}</dt>
        <dd>{notional > 0 && market.kind === 'perp' ? formatUsdValue(notional / leverage) : '—'}</dd>
      </div>
      {fillsAtMarket(type) && type !== 'twap' ? (
        <div title={t('slippageHint', { price: limitPrice || '—' })}>
          <dt>{t('slippage')}</dt>
          <dd className={styles.accentValue}>{t('slippageMax', { pct: +(slippage * 100).toFixed(2) })}</dd>
        </div>
      ) : null}
      <div title={t('feesHint')}>
        <dt>{t('fees')}</dt>
        <dd>{withBuilder ? `${feeLine} + ${builderFeeRate / 1000}%` : feeLine}</dd>
      </div>
    </dl>
  );
};

export default OrderSummary;
