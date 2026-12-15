'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { builderFee } from '@/lib/config/network';
import { displayPrice } from '@/lib/hyperliquid/precision';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';
import { HL_MAKER_FEE_PCT, HL_TAKER_FEE_PCT } from '@/lib/vaults/math';

import type { OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

type Props = {
  market: Market;
  type: OrderType;
  liquidation: number | null;
  notional: number;
  leverage: number;
  limitPrice: string;
  slippage: number;
  /** The builder fee is added to the fee line. */
  withBuilder: boolean;
};

/** The order's liquidation estimate, value, margin, slippage and fees. */
const OrderSummary: React.FC<Props> = ({
  market,
  type,
  liquidation,
  notional,
  leverage,
  limitPrice,
  slippage,
  withBuilder,
}) => {
  const t = useTranslations('OrderForm');
  const feeLine = `${HL_TAKER_FEE_PCT}% / ${HL_MAKER_FEE_PCT}%`;

  return (
    <dl className={styles.summary}>
      {market.kind === 'perp' ? (
        <div title={t('liquidationHint')}>
          <dt>{t('liquidation')}</dt>
          <dd>{liquidation !== null ? displayPrice(liquidation, market.szDecimals, market.kind) : '—'}</dd>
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
      {type === 'market' ? (
        <div title={t('slippageHint', { price: limitPrice || '—' })}>
          <dt>{t('slippage')}</dt>
          <dd className={styles.accentValue}>{t('slippageMax', { pct: +(slippage * 100).toFixed(2) })}</dd>
        </div>
      ) : null}
      <div title={t('feesHint')}>
        <dt>{t('fees')}</dt>
        <dd>{withBuilder ? `${feeLine} + ${builderFee / 1000}%` : feeLine}</dd>
      </div>
    </dl>
  );
};

export default OrderSummary;
