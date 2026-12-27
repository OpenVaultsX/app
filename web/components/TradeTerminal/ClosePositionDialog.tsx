'use client';

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { closePctOfSize, closeSizeAtPct, marketSlippage } from '@/components/OrderForm/orderMath';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { displayPrice, formatPrice, formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import type { CorePositionView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { formatSignedUsd, formatUsdValue } from '@/lib/utils/format';
import { BPS } from '@/lib/vaults/math';

import SizeSlider from './SizeSlider';
import styles from './PositionDialogs.module.scss';

/** What the dialog asks the terminal to send: a reduce-only order against the position. */
export type CloseOrder = {
  type: 'limit' | 'market';
  /** Limit price (limit) or the worst price taken (market), rounded to the market's rules. */
  price: string;
  /** Coins to close, rounded to the market's lot. */
  size: string;
};

type Props = {
  position: CorePositionView;
  market: Market;
  /** Live mid of the market; null while unknown. */
  mid: number | null;
  /** Which type the dialog opens on. */
  initialType: CloseOrder['type'];
  strict: boolean;
  priceBandBps: number;
  onConfirm: (order: CloseOrder) => Promise<void>;
  trigger: (open: () => void) => React.ReactNode;
};

/**
 * Hyperliquid's "Limit Close" for a position: the price (Mid fills the mid), the size prefilled with the whole
 * position, a % slider to close part of it, and confirm. The type switch makes it a market close of that part.
 */
const ClosePositionDialog: React.FC<Props> = ({
  position,
  market,
  mid,
  initialType,
  strict,
  priceBandBps,
  onConfirm,
  trigger,
}) => {
  const t = useTranslations('Terminal');
  const dialog = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<CloseOrder['type']>(initialType);
  const [price, setPrice] = useState('');
  const [size, setSize] = useState('');
  const [unit, setUnit] = useState<SizeUnit>('coin');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coin = market.label.split(/[-/]/)[0];
  const whole = Math.abs(position.size);
  const isLong = position.size > 0;
  const reference = mid ?? position.markPx;
  const slippage = marketSlippage(strict, priceBandBps);
  const limitPx = type === 'limit' ? Number(price) : reference;
  // Market: the worst price the IOC takes, so the size in USD and the PnL estimate are at the reference itself.
  const pricing = type === 'limit' ? (limitPx > 0 ? limitPx : reference) : reference;
  const coins = unit === 'usd' ? (pricing > 0 ? Number(size) / pricing : 0) : Number(size);
  const sizeText = coins > 0 ? formatSize(Math.min(coins, whole), market.szDecimals) : '';
  const pct = closePctOfSize(Number(sizeText), position.size);
  const closing = Number(sizeText);
  const pnl = closing > 0 ? (pricing - position.entryPx) * closing * (isLong ? 1 : -1) : null;
  const band = priceBandBps / Number(BPS);
  const outOfBand = strict && type === 'limit' && limitPx > 0 && mid !== null && Math.abs(limitPx / mid - 1) > band;
  const sentPrice =
    type === 'limit'
      ? limitPx > 0
        ? formatPrice(limitPx, market.szDecimals, market.kind)
        : ''
      : reference > 0
        ? marketPrice(reference, !isLong, slippage, market.szDecimals, market.kind)
        : '';
  const canConfirm = closing > 0 && Boolean(sentPrice) && !outOfBand && !busy;

  const open = () => {
    setType(initialType);
    setUnit('coin');
    setPrice(reference > 0 ? formatPrice(reference, market.szDecimals, market.kind) : '');
    setSize(formatSize(whole, market.szDecimals));
    setError(null);
    dialog.current?.showModal();
  };
  const setPct = (value: number) => {
    const next = closeSizeAtPct(position.size, value, market.szDecimals);
    setSize(unit === 'usd' ? String(Math.round(Number(next) * pricing * 100) / 100) : next);
  };
  const switchUnit = (next: SizeUnit) => {
    if (next === unit) return;
    if (closing > 0 && pricing > 0) {
      setSize(next === 'usd' ? String(Math.round(closing * pricing * 100) / 100) : sizeText);
    }
    setUnit(next);
  };
  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ type, price: sentPrice, size: sizeText });
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('closeFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {trigger(open)}
      <dialog
        ref={dialog}
        className={styles.dialog}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.panel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('closeDialog')}
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
          <h3>{t(type === 'limit' ? 'limitClose.title' : 'marketClose.title', { coin })}</h3>
          <p className={styles.lead}>
            {type === 'limit' ? t('limitClose.lead') : t('marketClose.lead', { pct: +(slippage * 100).toFixed(2) })}
          </p>

          <label className={styles.field}>
            <span>{t('limitClose.type')}</span>
            <select
              value={type}
              onChange={(event) => setType(event.target.value as CloseOrder['type'])}
            >
              <option value="limit">{t('closeLimit')}</option>
              <option value="market">{t('closeMarket')}</option>
            </select>
          </label>

          {type === 'limit' ? (
            <label className={styles.field}>
              <span>{t('price')} (USDC)</span>
              <input
                type="number"
                inputMode="decimal"
                value={price}
                placeholder="0"
                onChange={(event) => setPrice(event.target.value)}
              />
              {reference > 0 ? (
                <button
                  type="button"
                  className={styles.action}
                  onClick={() => setPrice(formatPrice(reference, market.szDecimals, market.kind))}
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
              onChange={(event) => setSize(event.target.value)}
            />
            <select
              value={unit}
              aria-label={t('sizeUnit')}
              onChange={(event) => switchUnit(event.target.value as SizeUnit)}
            >
              <option value="coin">{coin}</option>
              <option value="usd">USDC</option>
            </select>
          </label>
          <SizeSlider
            pct={pct}
            onPct={setPct}
            label={t('limitClose.share')}
          />

          <dl className={styles.summary}>
            <div>
              <dt>{t('limitClose.closes')}</dt>
              <dd>
                {closing > 0 ? `${sizeText} ${coin} (${formatUsdValue(closing * pricing)})` : '—'}
                {closing > 0 && pct < 100 ? ` ${t('limitClose.ofPosition', { pct: Math.round(pct) })}` : ''}
              </dd>
            </div>
            <div>
              <dt>{t('limitClose.estimatedPnl')}</dt>
              <dd className={pnl === null ? undefined : pnl >= 0 ? styles.up : styles.down}>
                {pnl === null ? '—' : formatSignedUsd(pnl)}
              </dd>
            </div>
            {type === 'market' && sentPrice ? (
              <div>
                <dt>{t('limitClose.worstPrice')}</dt>
                <dd>{displayPrice(Number(sentPrice), market.szDecimals, market.kind)}</dd>
              </div>
            ) : null}
          </dl>

          {outOfBand ? <p className={styles.warning}>{t('limitClose.outOfBand', { pct: band * 100 })}</p> : null}
          <button
            type="button"
            className={clsx(styles.confirm, type === 'market' && styles.danger)}
            disabled={!canConfirm}
            onClick={() => void confirm()}
          >
            {busy ? t('closing') : t('limitClose.confirm')}
          </button>
          {error ? <p className={styles.error}>{error}</p> : null}
        </div>
      </dialog>
    </>
  );
};

export default ClosePositionDialog;
