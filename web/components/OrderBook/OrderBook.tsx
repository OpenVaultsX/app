'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useLocale, useTranslations } from 'next-intl';

import { useOrderBook, useTrades, type Book } from '@/lib/hooks/useMarketData';
import type { SizeUnit } from '@/lib/types/market';
import { NUMBER_LOCALE } from '@/lib/utils/format';

import styles from './OrderBook.module.scss';

const DEPTH = 11;

export type Aggregation = 2 | 3 | 4 | 5 | null;

/** Price step of each aggregation at `mid`: Hyperliquid groups levels to n significant figures. */
export function aggregationSteps(mid: number, priceDecimals: number): { value: Aggregation; step: number }[] {
  if (!(mid > 0)) return [{ value: null, step: 1 / 10 ** priceDecimals }];
  const exponent = Math.floor(Math.log10(mid));
  // The finest step is the market's tick: at most 5 significant figures and at most `priceDecimals` decimals.
  const full = Math.max(1 / 10 ** priceDecimals, 10 ** (exponent - 4));
  const steps: { value: Aggregation; step: number }[] = [{ value: null, step: full }];
  for (const n of [5, 4, 3, 2] as const) {
    const step = 10 ** (exponent - n + 1);
    if (step > steps[steps.length - 1].step * 1.0001) steps.push({ value: n, step });
  }
  return steps;
}

const stepLabel = (step: number) =>
  step.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: Math.max(0, -Math.floor(Math.log10(step))) });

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
  const locale = useLocale();
  const book = useOrderBook(coin || undefined, aggregation);
  const trades = useTrades(coin || undefined);
  const [view, setView] = useState<'book' | 'trades'>('book');
  const [unit, setUnit] = useState<SizeUnit>('usd');
  const steps = aggregationSteps(mid ?? 0, priceDecimals);
  const step = steps.find((s) => s.value === aggregation)?.step ?? steps[0].step;
  const bookDecimals = Math.min(priceDecimals, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  const fmt = (value: number, decimals: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const px = (value: number) => fmt(value, priceDecimals);
  const bookPx = (value: number) => fmt(value, bookDecimals);
  const sz = (value: number) => fmt(value, sizeDecimals);
  // In USD, as Hyperliquid shows it: whole dollars.
  const amount = (value: number) => (unit === 'usd' ? fmt(value, 0) : sz(value));
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const cumulative = (levels: Book['asks']) => {
    let total = 0;
    return levels.slice(0, DEPTH).map((level) => {
      const size = unit === 'usd' ? level.sz * level.px : level.sz;
      return { px: level.px, sz: size, total: (total += size) };
    });
  };
  const asks = book ? cumulative(book.asks).reverse() : [];
  const bids = book ? cumulative(book.bids) : [];
  // A side with fewer levels than the depth keeps its rows as blanks, so the spread row and the bids stay put when a
  // level comes or goes.
  const askBlanks = book ? Math.max(0, DEPTH - asks.length) : 0;
  const bidBlanks = book ? Math.max(0, DEPTH - bids.length) : 0;
  const blanks = (count: number, side: string) =>
    Array.from({ length: count }, (_, i) => (
      <div
        key={`${side}-blank-${i}`}
        className={styles.blank}
        aria-hidden="true"
      />
    ));
  const deepest = Math.max(asks[0]?.total ?? 0, bids.at(-1)?.total ?? 0, 1e-9);
  const bestAsk = book?.asks[0]?.px;
  const bestBid = book?.bids[0]?.px;
  const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : null;

  return (
    <div className={styles.panel}>
      <div
        className={styles.tabs}
        role="tablist"
      >
        {(['book', 'trades'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            className={clsx(styles.tab, view === value && styles.active)}
            onClick={() => setView(value)}
          >
            {t(value === 'book' ? 'book' : 'trades')}
          </button>
        ))}
      </div>

      {view === 'book' ? (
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
              {steps.map((option) => (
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
              onChange={(event) => setUnit(event.target.value as SizeUnit)}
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
            {blanks(askBlanks, 'a')}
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
              <span>{spread !== null && bestBid ? `${((spread / bestBid) * 100).toFixed(3)}%` : ''}</span>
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
            {blanks(bidBlanks, 'b')}
          </div>
        </div>
      ) : (
        <div className={clsx(styles.book, styles.tape)}>
          <div className={styles.head}>
            <span>{t('price')}</span>
            <span>{t('size')}</span>
            <span>{t('time')}</span>
          </div>
          {trades.length === 0 ? <p className={styles.empty}>{t('waitingTrades')}</p> : null}
          {trades.map((trade) => (
            <div
              key={trade.id}
              className={clsx(styles.row, styles.static)}
            >
              <span className={trade.side === 'buy' ? styles.bid : styles.ask}>{px(trade.px)}</span>
              <span>{sz(trade.sz)}</span>
              <span className={styles.muted}>{time.format(trade.time)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default OrderBook;
