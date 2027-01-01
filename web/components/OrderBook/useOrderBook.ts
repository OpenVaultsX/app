'use client';

import { useState } from 'react';
import { useLocale } from 'next-intl';

import { useOrderBook as useBookStream, useTrades, type Book } from '@/lib/hooks/useMarketData';
import type { SizeUnit } from '@/lib/types/market';
import { NUMBER_LOCALE } from '@/lib/utils/format';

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

export const stepLabel = (step: number) =>
  step.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: Math.max(0, -Math.floor(Math.log10(step))) });

/** The levels nearest the spread, up to the depth shown, each with the size summed from the spread outwards. */
export const cumulative = (levels: Book['asks'], unit: SizeUnit) => {
  let total = 0;
  return levels.slice(0, DEPTH).map((level) => {
    const size = unit === 'usd' ? level.sz * level.px : level.sz;
    return { px: level.px, sz: size, total: (total += size) };
  });
};

type Args = { coin: string; mid: number | null; aggregation: Aggregation; priceDecimals: number; sizeDecimals: number };

/**
 * The book and tape column: the two streams (read here, so only this column re-renders with them), the tab and size
 * unit, and the levels as the rows show them.
 */
export function useOrderBook({ coin, mid, aggregation, priceDecimals, sizeDecimals }: Args) {
  const locale = useLocale();
  const book = useBookStream(coin || undefined, aggregation);
  const trades = useTrades(coin || undefined);
  const [view, setView] = useState<'book' | 'trades'>('book');
  const [unit, setUnit] = useState<SizeUnit>('usd');
  const steps = aggregationSteps(mid ?? 0, priceDecimals);
  const step = steps.find((s) => s.value === aggregation)?.step ?? steps[0].step;
  const bookDecimals = Math.min(priceDecimals, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  const fmt = (value: number, decimals: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const sz = (value: number) => fmt(value, sizeDecimals);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const asks = book ? cumulative(book.asks, unit).reverse() : [];
  const bids = book ? cumulative(book.bids, unit) : [];
  const bestAsk = book?.asks[0]?.px;
  const bestBid = book?.bids[0]?.px;
  const spread = bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : null;

  return {
    book,
    trades,
    view,
    setView,
    unit,
    setUnit,
    steps,
    asks,
    bids,
    // A side with fewer levels than the depth keeps its rows as blanks, so the spread row and the bids stay put when
    // a level comes or goes.
    askBlanks: book ? Math.max(0, DEPTH - asks.length) : 0,
    bidBlanks: book ? Math.max(0, DEPTH - bids.length) : 0,
    deepest: Math.max(asks[0]?.total ?? 0, bids.at(-1)?.total ?? 0, 1e-9),
    bestBid,
    spread,
    px: (value: number) => fmt(value, priceDecimals),
    bookPx: (value: number) => fmt(value, bookDecimals),
    sz,
    // In USD, as Hyperliquid shows it: whole dollars.
    amount: (value: number) => (unit === 'usd' ? fmt(value, 0) : sz(value)),
    time: (at: number) => time.format(at),
  };
}
