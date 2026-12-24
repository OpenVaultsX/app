'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { Tif } from '@/lib/hooks/usePlaceOrder';

import type { SizeUnit } from '@/lib/types/market';

import type { OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

const TICKS = [0, 25, 50, 75, 100];

type Props = {
  type: OrderType;
  price: string;
  onPrice: (price: string) => void;
  /** Fills the price with the mid; absent when there is no mid. */
  onMid: (() => void) | null;
  size: string;
  onSize: (size: string) => void;
  unit: SizeUnit;
  onUnit: (unit: SizeUnit) => void;
  coin: string;
  /** The size as a share of buying power, 0–100. */
  pct: number;
  onPct: (pct: number) => void;
  reduceOnly: boolean;
  onReduceOnly: (reduceOnly: boolean) => void;
  tif: Tif;
  onTif: (tif: Tif) => void;
};

/** Limit price, size with its unit, the size slider, reduce-only and time in force. */
const OrderFields: React.FC<Props> = ({
  type,
  price,
  onPrice,
  onMid,
  size,
  onSize,
  unit,
  onUnit,
  coin,
  pct,
  onPct,
  reduceOnly,
  onReduceOnly,
  tif,
  onTif,
}) => {
  const t = useTranslations('OrderForm');

  return (
    <>
      {type === 'limit' ? (
        <label className={styles.field}>
          <span>{t('price')}</span>
          <input
            type="number"
            inputMode="decimal"
            value={price}
            placeholder="0"
            onChange={(event) => onPrice(event.target.value)}
          />
          {onMid ? (
            <button
              type="button"
              className={styles.fieldAction}
              onClick={onMid}
            >
              {t('mid')}
            </button>
          ) : null}
        </label>
      ) : null}
      <label className={styles.field}>
        <span>{t('size')}</span>
        <input
          type="number"
          inputMode="decimal"
          value={size}
          placeholder="0"
          onChange={(event) => onSize(event.target.value)}
        />
        <select
          className={styles.unitSelect}
          value={unit}
          aria-label={t('sizeUnit')}
          onChange={(event) => onUnit(event.target.value as SizeUnit)}
        >
          <option value="coin">{coin}</option>
          <option value="usd">USD</option>
        </select>
      </label>

      <div className={styles.slider}>
        <div className={styles.track}>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(pct)}
            aria-label={t('sizePct')}
            style={{ '--fill': `${pct}%` } as React.CSSProperties}
            onChange={(event) => onPct(Number(event.target.value))}
          />
          <div
            className={styles.ticks}
            aria-hidden="true"
          >
            {TICKS.map((tick) => (
              <button
                key={tick}
                type="button"
                tabIndex={-1}
                className={clsx(styles.tick, pct >= tick && styles.tickOn)}
                style={{ left: `${tick}%` }}
                onClick={() => onPct(tick)}
              />
            ))}
          </div>
        </div>
        <label className={styles.pctBox}>
          <input
            type="number"
            min={0}
            max={100}
            value={Math.round(pct)}
            aria-label={t('sizePct')}
            onChange={(event) => onPct(Math.min(100, Math.max(0, Number(event.target.value) || 0)))}
          />
          <span>%</span>
        </label>
      </div>

      <div className={styles.options}>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={reduceOnly}
            onChange={(event) => onReduceOnly(event.target.checked)}
          />
          {t('reduceOnly')}
        </label>
        {type === 'limit' ? (
          <label className={styles.tifLabel}>
            <span title={t('tifHint')}>TIF</span>
            <select
              className={styles.select}
              value={tif}
              aria-label={t('tif')}
              onChange={(event) => onTif(event.target.value as Tif)}
            >
              <option value="Gtc">GTC</option>
              <option value="Alo">ALO</option>
              <option value="Ioc">IOC</option>
            </select>
          </label>
        ) : null}
      </div>
    </>
  );
};

export default OrderFields;
