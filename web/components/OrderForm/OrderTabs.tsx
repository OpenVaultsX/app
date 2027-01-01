'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { PRO_TYPES, type OrderType } from './orderMath';
import styles from './OrderForm.module.scss';
import { useOrderTabs } from './useOrderTabs';

type Props = {
  type: OrderType;
  onType: (type: OrderType) => void;
  isBuy: boolean;
  onSide: (side: 'buy' | 'sell') => void;
  /** Perps say long/short, spot says buy/sell. */
  perp: boolean;
  /** The Pro types are offered (API vaults); a public vault's contract sends limit orders only. */
  pro: boolean;
};

/** Market / Limit / Pro tabs (Pro opens the list of trigger, scale and TWAP types), then the buy and sell sides. */
const OrderTabs: React.FC<Props> = ({ type, onType, isBuy, onSide, perp, pro }) => {
  const t = useTranslations('OrderForm');
  const vm = useOrderTabs();
  const isPro = PRO_TYPES.includes(type);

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
        {pro ? (
          <div
            ref={vm.wrap}
            className={styles.proWrap}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isPro}
              aria-haspopup="menu"
              aria-expanded={vm.open}
              className={clsx(styles.typeTab, isPro && styles.typeActive)}
              onClick={vm.toggle}
            >
              {isPro ? t(type) : t('pro')} ▾
            </button>
            {vm.open ? (
              <div
                className={styles.proMenu}
                role="menu"
              >
                {PRO_TYPES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={type === value}
                    className={clsx(styles.proItem, type === value && styles.proItemOn)}
                    onClick={() => {
                      onType(value);
                      vm.close();
                    }}
                  >
                    {t(value)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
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
