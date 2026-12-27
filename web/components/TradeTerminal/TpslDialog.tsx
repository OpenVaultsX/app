'use client';

import React, { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { closePctOfSize, closeSizeAtPct } from '@/components/OrderForm/orderMath';
import TpslFields, { EMPTY_TPSL, readTpsl, type TpslState } from '@/components/OrderForm/TpslFields';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import { formatPrice, formatSize } from '@/lib/hyperliquid/precision';
import type { CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import { formatPrice as showPrice, formatUsdValue } from '@/lib/utils/format';

import SizeSlider from './SizeSlider';
import styles from './PositionDialogs.module.scss';

/** One leg of a position's TP/SL: where it triggers and, with a limit price, where it then rests. */
export type TpslLeg = { triggerPx: string; limitPx: string | null };

export type TpslRequest = {
  tp: TpslLeg | null;
  sl: TpslLeg | null;
  /** Coins the legs cover; null for the whole position, following its size. */
  size: string | null;
  /** The position's TP/SL orders to cancel first. */
  replace: CoreOrderView[];
};

type Props = {
  position: CorePositionView;
  market: Market;
  /** Live mark price the triggers are checked against. */
  mark: number;
  /** The position's TP/SL orders resting now. */
  existing: CoreOrderView[];
  onConfirm: (request: TpslRequest) => Promise<void>;
  trigger: (open: () => void) => React.ReactNode;
};

const CLASSES = { field: styles.field, pair: styles.pair, action: styles.action, warning: styles.warning };

/**
 * Hyperliquid's "TP/SL for Position": a take-profit and a stop-loss price, each in sync with the gain or loss it
 * means (% of the entry price or USD on the size); the whole position by default, or an amount; market orders when
 * triggered, or limit orders at a price. Confirm sends the legs as reduce-only trigger orders.
 */
const TpslDialog: React.FC<Props> = ({ position, market, mark, existing, onConfirm, trigger }) => {
  const t = useTranslations('Terminal');
  const dialog = useRef<HTMLDialogElement>(null);
  const [legs, setLegs] = useState<TpslState>(EMPTY_TPSL);
  const [amount, setAmount] = useState(false);
  const [size, setSize] = useState('');
  const [limits, setLimits] = useState(false);
  const [replace, setReplace] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coin = market.label.split(/[-/]/)[0];
  const isLong = position.size > 0;
  const whole = Math.abs(position.size);
  const coins = amount ? Math.min(Number(size) || 0, whole) : whole;
  const sizeText = formatSize(coins, market.szDecimals);
  const pct = closePctOfSize(coins, position.size);
  const px = (value: number) => formatPrice(value, market.szDecimals, market.kind);
  const read = readTpsl(legs, mark, isLong);

  const open = () => {
    setLegs(EMPTY_TPSL);
    setAmount(false);
    setSize(formatSize(whole, market.szDecimals));
    setLimits(false);
    setReplace(true);
    setError(null);
    dialog.current?.showModal();
  };

  const canConfirm =
    !busy &&
    (read.tp !== null || read.sl !== null) &&
    !read.tpWrong &&
    !read.slWrong &&
    (!limits || (!read.tpLimitMissing && !read.slLimitMissing)) &&
    (!amount || coins > 0);

  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setError(null);
    const leg = (price: number | null, limit: string): TpslLeg | null =>
      price !== null ? { triggerPx: px(price), limitPx: limits ? px(Number(limit)) : null } : null;
    try {
      await onConfirm({
        tp: leg(read.tp, legs.tp.limit),
        sl: leg(read.sl, legs.sl.limit),
        size: amount ? sizeText : null,
        replace: replace ? existing : [],
      });
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('tpsl.failed'));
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
          <h3>{t('tpsl.title')}</h3>
          <dl className={styles.facts}>
            <div>
              <dt>{t('col.market')}</dt>
              <dd>{coin}</dd>
            </div>
            <div>
              <dt>{t('tpsl.position')}</dt>
              <dd className={isLong ? styles.up : styles.down}>
                {formatSize(position.size, market.szDecimals)} {coin}
              </dd>
            </div>
            <div>
              <dt>{t('col.entry')}</dt>
              <dd>{showPrice(position.entryPx)}</dd>
            </div>
            <div>
              <dt>{t('col.mark')}</dt>
              <dd>{showPrice(mark)}</dd>
            </div>
          </dl>

          <TpslFields
            value={legs}
            onChange={setLegs}
            entry={position.entryPx}
            isLong={isLong}
            coins={coins}
            reference={mark}
            market={market}
            limits={limits}
            classes={CLASSES}
          />

          <label className={styles.check}>
            <input
              type="checkbox"
              checked={amount}
              onChange={(event) => setAmount(event.target.checked)}
            />
            {t('tpsl.configureAmount')}
          </label>
          {amount ? (
            <>
              <label className={styles.field}>
                <span>{t('size')}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  value={size}
                  placeholder="0"
                  onChange={(event) => setSize(event.target.value)}
                />
                <span>{coin}</span>
              </label>
              <SizeSlider
                pct={pct}
                onPct={(value) => setSize(closeSizeAtPct(position.size, value, market.szDecimals))}
                label={t('limitClose.share')}
              />
            </>
          ) : null}
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={limits}
              onChange={(event) => setLimits(event.target.checked)}
            />
            {t('tpsl.limitPrices')}
          </label>
          {existing.length ? (
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={replace}
                onChange={(event) => setReplace(event.target.checked)}
              />
              {t('tpsl.replace', { count: existing.length })}
            </label>
          ) : null}

          <dl className={styles.summary}>
            <div>
              <dt>{t('tpsl.covers')}</dt>
              <dd>
                {sizeText} {coin} ({formatUsdValue(coins * mark)})
              </dd>
            </div>
          </dl>
          <button
            type="button"
            className={styles.confirm}
            disabled={!canConfirm}
            onClick={() => void confirm()}
          >
            {busy ? t('tpsl.saving') : t('tpsl.confirm')}
          </button>
          {error ? <p className={styles.error}>{error}</p> : null}
          <p className={styles.note}>{t('tpsl.note')}</p>
        </div>
      </dialog>
    </>
  );
};

export default TpslDialog;
