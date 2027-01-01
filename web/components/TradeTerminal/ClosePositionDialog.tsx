'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { displayPrice, formatSize } from '@/lib/hyperliquid/precision';
import type { CorePositionView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { formatPrice as showPrice, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';

import SizeSlider from './SizeSlider';
import styles from './PositionDialogs.module.scss';
import { useClosePositionDialog } from './useClosePositionDialog';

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
 * Hyperliquid's "Limit Close" and the market close for a position: the position's figures, the price (Mid fills the
 * mid; a market close takes the worst price within the slippage allowance), the size prefilled with the whole
 * position, a % slider to close part of it, the PnL it locks in, and confirm. Nothing is sent before the confirm
 * button.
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
  const vm = useClosePositionDialog({ position, market, mid, initialType, strict, priceBandBps, onConfirm });
  const { coin, whole, isLong, q, band, pctRound, type, busy } = vm;

  return (
    <>
      {trigger(vm.open)}
      <dialog
        ref={vm.dialog}
        className={styles.dialog}
        onClick={(event) => vm.backdropClick(event.target)}
      >
        <div className={styles.panel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('closeDialog')}
            onClick={vm.close}
          >
            ×
          </button>
          <h3>{t(type === 'limit' ? 'limitClose.title' : 'marketClose.title', { coin })}</h3>
          <p className={styles.lead}>
            {type === 'limit' ? t('limitClose.lead') : t('marketClose.lead', { pct: +(q.slippage * 100).toFixed(2) })}
          </p>

          <dl className={styles.facts}>
            <div>
              <dt>{t('tpsl.position')}</dt>
              <dd className={isLong ? styles.up : styles.down}>
                {t(isLong ? 'long' : 'short')} {formatSize(whole, market.szDecimals)} {coin}
              </dd>
            </div>
            <div>
              <dt>{t('col.entry')}</dt>
              <dd>{showPrice(position.entryPx)}</dd>
            </div>
            <div>
              <dt>{t('col.mark')}</dt>
              <dd>{showPrice(position.markPx)}</dd>
            </div>
            <div>
              <dt>{t('unrealizedPnl')}</dt>
              <dd className={position.unrealizedPnl >= 0 ? styles.up : styles.down}>
                {formatSignedUsd(position.unrealizedPnl)}
              </dd>
            </div>
          </dl>

          <label className={styles.field}>
            <span>{t('limitClose.type')}</span>
            <select
              value={type}
              onChange={(event) => vm.setType(event.target.value as CloseOrder['type'])}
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
                value={vm.price}
                placeholder="0"
                onChange={(event) => vm.setPrice(event.target.value)}
              />
              {q.reference > 0 ? (
                <button
                  type="button"
                  className={styles.action}
                  onClick={vm.fillMid}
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
              value={vm.size}
              placeholder="0"
              onChange={(event) => vm.setSize(event.target.value)}
            />
            <select
              value={vm.unit}
              aria-label={t('sizeUnit')}
              onChange={(event) => vm.switchUnit(event.target.value as SizeUnit)}
            >
              <option value="coin">{coin}</option>
              <option value="usd">USDC</option>
            </select>
          </label>
          <SizeSlider
            pct={q.pct}
            onPct={vm.setPct}
            label={t('limitClose.share')}
          />

          <dl className={styles.summary}>
            <div>
              <dt>{t('limitClose.closes')}</dt>
              <dd>
                {q.closing > 0 ? `${q.sizeText} ${coin} (${formatUsdValue(q.usd)})` : '—'}
                {q.closing > 0 && q.pct < 100 ? ` ${t('limitClose.ofPosition', { pct: pctRound })}` : ''}
              </dd>
            </div>
            <div>
              <dt>{t('limitClose.estimatedPnl')}</dt>
              <dd className={q.pnl === null ? undefined : q.pnl >= 0 ? styles.up : styles.down}>
                {q.pnl === null ? '—' : formatSignedUsd(q.pnl)}
              </dd>
            </div>
            {type === 'market' ? (
              <div>
                <dt>{t('limitClose.worstPrice')}</dt>
                <dd>{q.sentPrice ? displayPrice(Number(q.sentPrice), market.szDecimals, market.kind) : '—'}</dd>
              </div>
            ) : null}
          </dl>

          {q.outOfBand ? <p className={styles.warning}>{t('limitClose.outOfBand', { pct: band * 100 })}</p> : null}
          <div className={styles.buttons}>
            <button
              type="button"
              className={styles.cancel}
              disabled={busy}
              onClick={vm.close}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className={clsx(styles.confirm, type === 'market' && styles.danger)}
              disabled={!vm.canConfirm}
              onClick={vm.confirm}
            >
              {busy
                ? t('closing')
                : type === 'market'
                  ? t('marketClose.confirm', { pct: pctRound })
                  : t('limitClose.confirm', { pct: pctRound })}
            </button>
          </div>
          {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
        </div>
      </dialog>
    </>
  );
};

export default ClosePositionDialog;
