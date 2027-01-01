'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { PRO_TYPES, type OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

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
  // The Pro menu: open or shut, closed by Esc or a click outside it.
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !wrap.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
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
            ref={wrap}
            className={styles.proWrap}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isPro}
              aria-haspopup="menu"
              aria-expanded={open}
              className={clsx(styles.typeTab, isPro && styles.typeActive)}
              onClick={() => setOpen((value) => !value)}
            >
              {isPro ? t(type) : t('pro')} ▾
            </button>
            {open ? (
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
                      setOpen(false);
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
