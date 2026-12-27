'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { Tif } from '@/lib/hooks/usePlaceOrder';

import type { SizeUnit } from '@/lib/types/market';

import { hasLimitPrice, isTriggerType, TWAP_MINUTES, type OrderType } from './orderMath';
import styles from './OrderForm.module.scss';

const TICKS = [0, 25, 50, 75, 100];
/** Quick picks for a TWAP's running time, in minutes. */
const TWAP_PRESETS = [30, 60, 240, 720];

export type ScaleFields = { start: string; end: string; count: string; skew: string };
export type TwapFields = { minutes: string; randomize: boolean };

type Props = {
  type: OrderType;
  price: string;
  onPrice: (price: string) => void;
  /** Fills the price with the mid; absent when there is no mid. */
  onMid: (() => void) | null;
  triggerPrice: string;
  onTriggerPrice: (price: string) => void;
  scale: ScaleFields;
  onScale: (patch: Partial<ScaleFields>) => void;
  twap: TwapFields;
  onTwap: (patch: Partial<TwapFields>) => void;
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

/** The fields of the chosen type: trigger and limit prices, the scale ladder, the TWAP time, then size, slider,
 *  reduce-only and time in force. */
const OrderFields: React.FC<Props> = ({
  type,
  price,
  onPrice,
  onMid,
  triggerPrice,
  onTriggerPrice,
  scale,
  onScale,
  twap,
  onTwap,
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
  const numberField = (label: string, value: string, onChange: (next: string) => void, extra?: React.ReactNode) => (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        value={value}
        placeholder="0"
        onChange={(event) => onChange(event.target.value)}
      />
      {extra}
    </label>
  );
  const midButton = onMid ? (
    <button
      type="button"
      className={styles.fieldAction}
      onClick={onMid}
    >
      {t('mid')}
    </button>
  ) : null;

  return (
    <>
      {isTriggerType(type)
        ? numberField(
            t('triggerPrice'),
            triggerPrice,
            onTriggerPrice,
            <span
              className={styles.fieldHint}
              title={t('triggerHint')}
            >
              ?
            </span>,
          )
        : null}
      {hasLimitPrice(type) ? numberField(t('price'), price, onPrice, midButton) : null}
      {type === 'scale' ? (
        <>
          <div className={styles.pair}>
            {numberField(t('scaleStart'), scale.start, (start) => onScale({ start }))}
            {numberField(t('scaleEnd'), scale.end, (end) => onScale({ end }))}
          </div>
          <div className={styles.pair}>
            {numberField(t('scaleCount'), scale.count, (count) => onScale({ count }))}
            {numberField(
              t('scaleSkew'),
              scale.skew,
              (skew) => onScale({ skew }),
              <span
                className={styles.fieldHint}
                title={t('scaleSkewHint')}
              >
                ?
              </span>,
            )}
          </div>
        </>
      ) : null}

      <label className={styles.field}>
        <span>{type === 'twap' ? t('totalSize') : t('size')}</span>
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

      {type === 'twap' ? (
        <>
          <label className={styles.field}>
            <span>{t('runningTime')}</span>
            <input
              type="number"
              inputMode="numeric"
              min={TWAP_MINUTES.min}
              max={TWAP_MINUTES.max}
              value={twap.minutes}
              onChange={(event) => onTwap({ minutes: event.target.value })}
            />
            <span className={styles.unitWord}>{t('minutes')}</span>
          </label>
          <div className={styles.chips}>
            {TWAP_PRESETS.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className={clsx(styles.chip, Number(twap.minutes) === minutes && styles.chipOn)}
                onClick={() => onTwap({ minutes: String(minutes) })}
              >
                {minutes < 60 ? `${minutes}m` : `${minutes / 60}h`}
              </button>
            ))}
          </div>
        </>
      ) : null}

      <div className={styles.options}>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={reduceOnly}
            onChange={(event) => onReduceOnly(event.target.checked)}
          />
          {t('reduceOnly')}
        </label>
        {type === 'twap' ? (
          <label
            className={styles.check}
            title={t('randomizeHint')}
          >
            <input
              type="checkbox"
              checked={twap.randomize}
              onChange={(event) => onTwap({ randomize: event.target.checked })}
            />
            {t('randomize')}
          </label>
        ) : null}
        {type === 'limit' || type === 'scale' ? (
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
