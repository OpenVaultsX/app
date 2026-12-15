'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

type Props = {
  type: OrderType;
  onType: (type: OrderType) => void;
  isBuy: boolean;
  onSide: (side: 'buy' | 'sell') => void;
  /** Perps say long/short, spot says buy/sell. */
  perp: boolean;
};

/** Market/limit tabs, then the buy and sell sides. */
const OrderTabs: React.FC<Props> = ({ type, onType, isBuy, onSide, perp }) => {
  const t = useTranslations('OrderForm');

  return (
    <>
      <div
        className={styles.typeTabs}
        role="tablist"
        aria-label={t('type')}
      >
        {(['market', 'limit'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={type === value}
            className={clsx(styles.typeTab, type === value && styles.typeActive)}
            onClick={() => onType(value)}
          >
            {t(value)}
          </button>
        ))}
      </div>

      <div
        className={styles.sides}
        role="radiogroup"
        aria-label={t('side')}
      >
        <button
          type="button"
          role="radio"
          aria-checked={isBuy}
          className={clsx(styles.sideButton, isBuy && styles.buyActive)}
          onClick={() => onSide('buy')}
        >
          {perp ? t('long') : t('buy')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={!isBuy}
          className={clsx(styles.sideButton, !isBuy && styles.sellActive)}
          onClick={() => onSide('sell')}
        >
          {perp ? t('short') : t('sell')}
        </button>
      </div>
    </>
  );
};

export default OrderTabs;
