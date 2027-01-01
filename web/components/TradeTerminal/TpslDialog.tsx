'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import TpslFields from '@/components/OrderForm/TpslFields';
import { formatSize } from '@/lib/hyperliquid/precision';
import type { CoreOrderView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';
import { formatPrice as showPrice, formatUsdValue } from '@/lib/utils/format';

import SizeSlider from './SizeSlider';
import styles from './PositionDialogs.module.scss';
import { useTpslDialog } from './useTpslDialog';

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
  const vm = useTpslDialog({ position, market, mark, existing, onConfirm });
  const { coin, isLong, coins, sizeText } = vm;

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
            value={vm.legs}
            onChange={vm.setLegs}
            entry={position.entryPx}
            isLong={isLong}
            coins={coins}
            reference={mark}
            market={market}
            limits={vm.limits}
            classes={CLASSES}
          />

          <label className={styles.check}>
            <input
              type="checkbox"
              checked={vm.amount}
              onChange={(event) => vm.setAmount(event.target.checked)}
            />
            {t('tpsl.configureAmount')}
          </label>
          {vm.amount ? (
            <>
              <label className={styles.field}>
                <span>{t('size')}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  value={vm.size}
                  placeholder="0"
                  onChange={(event) => vm.setSize(event.target.value)}
                />
                <span>{coin}</span>
              </label>
              <SizeSlider
                pct={vm.pct}
                onPct={vm.setPct}
                label={t('limitClose.share')}
              />
            </>
          ) : null}
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={vm.limits}
              onChange={(event) => vm.setLimits(event.target.checked)}
            />
            {t('tpsl.limitPrices')}
          </label>
          {existing.length ? (
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={vm.replace}
                onChange={(event) => vm.setReplace(event.target.checked)}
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
            disabled={!vm.canConfirm}
            onClick={vm.confirm}
          >
            {vm.busy ? t('tpsl.saving') : t('tpsl.confirm')}
          </button>
          {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
          <p className={styles.note}>{t('tpsl.note')}</p>
        </div>
      </dialog>
    </>
  );
};

export default TpslDialog;
