'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { SizeUnit } from '@/lib/types/market';

import TabBar from '@/ui/TabBar/TabBar';

import styles from './OrderBook.module.scss';
import { stepLabel, useOrderBook, type Aggregation } from './useOrderBook';

export type { Aggregation } from './useOrderBook';

type Props = {
  /** Hyperliquid's coin key of the market shown; '' while none is selected. */
  coin: string;
  mid: number | null;
  aggregation: Aggregation;
  onAggregation: (value: Aggregation) => void;
  priceDecimals: number;
  sizeDecimals: number;
  onPick: (price: number) => void;
};

/**
 * Order book and the trade tape in one column. Depth bars show the cumulative size from the spread outwards, so
 * the shape of the book reads at a glance; clicking a level puts its price into the order form. The book and tape
 * streams are read here, several updates a second, so only this column re-renders with them.
 */
const OrderBook: React.FC<Props> = ({ coin, mid, aggregation, onAggregation, priceDecimals, sizeDecimals, onPick }) => {
  const t = useTranslations('Terminal');
  const vm = useOrderBook({ coin, mid, aggregation, priceDecimals, sizeDecimals });
  const { book, unit, asks, bids, deepest, spread, bookPx, amount } = vm;
  const blanks = (count: number, side: string) =>
    Array.from({ length: count }, (_, i) => (
      <div
        key={`${side}-blank-${i}`}
        className={styles.blank}
        aria-hidden="true"
      />
    ));

  return (
    <div className={styles.panel}>
      <TabBar
        size="dense"
        fill
        value={vm.view}
        options={(['book', 'trades'] as const).map((value) => ({ value, label: t(value) }))}
        onChange={vm.setView}
      />

      {vm.view === 'book' ? (
        <div className={styles.book}>
          <div className={styles.toolbar}>
            <select
              className={styles.select}
              aria-label={t('aggregation')}
              value={aggregation ?? 'full'}
              onChange={(event) =>
                onAggregation(event.target.value === 'full' ? null : (Number(event.target.value) as Aggregation))
              }
            >
              {vm.steps.map((option) => (
                <option
                  key={option.value ?? 'full'}
                  value={option.value ?? 'full'}
                >
                  {stepLabel(option.step)}
                </option>
              ))}
            </select>
            <select
              className={styles.select}
              aria-label={t('sizeUnit')}
              value={unit}
              onChange={(event) => vm.setUnit(event.target.value as SizeUnit)}
            >
              <option value="coin">{coin}</option>
              <option value="usd">USD</option>
            </select>
          </div>
          <div className={styles.head}>
            <span>{t('price')}</span>
            <span>
              {t('size')} ({unit === 'usd' ? 'USD' : coin})
            </span>
            <span>
              {t('total')} ({unit === 'usd' ? 'USD' : coin})
            </span>
          </div>
          {!book ? <p className={styles.empty}>{t('loadingBook')}</p> : null}
          {/* Asks sit on the spread from above and bids hang below it; each half shows the levels nearest the spread
              that fit and cuts the far ones, so the spread stays in the middle and the book never scrolls. */}
          <div className={clsx(styles.side, styles.asksSide)}>
            {blanks(vm.askBlanks, 'a')}
            {asks.map((level) => (
              <button
                key={`a-${level.px}`}
                type="button"
                className={styles.row}
                onClick={() => onPick(level.px)}
              >
                <span
                  className={clsx(styles.bar, styles.askBar)}
                  style={{ width: `${(level.total / deepest) * 100}%` }}
                />
                <span className={styles.ask}>{bookPx(level.px)}</span>
                <span>{amount(level.sz)}</span>
                <span>{amount(level.total)}</span>
              </button>
            ))}
          </div>
          {book ? (
            <div className={styles.spread}>
              <span>{t('spreadLabel')}</span>
              <span>{spread !== null ? bookPx(spread) : '—'}</span>
              <span>{spread !== null && vm.bestBid ? `${((spread / vm.bestBid) * 100).toFixed(3)}%` : ''}</span>
            </div>
          ) : null}
          <div className={clsx(styles.side, styles.bidsSide)}>
            {bids.map((level) => (
              <button
                key={`b-${level.px}`}
                type="button"
                className={styles.row}
                onClick={() => onPick(level.px)}
              >
                <span
                  className={clsx(styles.bar, styles.bidBar)}
                  style={{ width: `${(level.total / deepest) * 100}%` }}
                />
                <span className={styles.bid}>{bookPx(level.px)}</span>
                <span>{amount(level.sz)}</span>
                <span>{amount(level.total)}</span>
              </button>
            ))}
            {blanks(vm.bidBlanks, 'b')}
          </div>
        </div>
      ) : (
        <div className={clsx(styles.book, styles.tape)}>
          <div className={styles.head}>
            <span>{t('price')}</span>
            <span>{t('size')}</span>
            <span>{t('time')}</span>
          </div>
          {vm.trades.length === 0 ? <p className={styles.empty}>{t('waitingTrades')}</p> : null}
          {vm.trades.map((trade) => (
            <div
              key={trade.id}
              className={clsx(styles.row, styles.static)}
            >
              <span className={trade.side === 'buy' ? styles.bid : styles.ask}>{vm.px(trade.px)}</span>
              <span>{vm.sz(trade.sz)}</span>
              <span className={styles.muted}>{vm.time(trade.time)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default OrderBook;
