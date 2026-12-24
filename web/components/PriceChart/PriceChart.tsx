'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import {
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  LineStyle,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';

import type { Fill } from '@/lib/hooks/useFills';
import type { Candle } from '@/lib/hooks/useMarketData';
import { useChartColors } from '@/lib/theme';

import styles from './PriceChart.module.scss';
import { formatSignedUsd, NUMBER_LOCALE } from '@/lib/utils/format';

/** The vault's position in this market, drawn as its entry and liquidation lines. */
export type ChartPosition = { size: number; entryPx: number; unrealizedPnl: number; liquidationPx: number | null };
/** A resting order in this market, drawn as a dashed line at its price. */
export type ChartOrder = { px: number; sz: number; isBuy: boolean; reduceOnly: boolean };

type Props = {
  candles: Candle[];
  last: Candle | null;
  /** The vault's trades in this market: B under the candle it happened in, S over it. */
  fills?: Fill[];
  position?: ChartPosition | null;
  orders?: ChartOrder[];
  /** Decimals the market's prices carry, for the price axis and the legend. */
  priceDecimals: number;
};

/** A point of the Shift-drag ruler, in chart pixels and in price / bar terms. */
type Point = { x: number; y: number; price: number; bar: number };

const PriceChart: React.FC<Props> = ({ candles, last, fills, position, orders, priceDecimals }) => {
  const t = useTranslations('Terminal');
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const [hovered, setHovered] = useState<Candle | null>(null);
  const [ruler, setRuler] = useState<{ from: Point; to: Point; done: boolean } | null>(null);
  const colors = useChartColors();
  const toVolume = (c: Candle) => ({
    time: c.time as UTCTimestamp,
    value: c.volume,
    color: c.close >= c.open ? colors.positiveVolume : colors.negativeVolume,
  });

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      // Both crosshair lines follow the pointer exactly instead of snapping to the candle.
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: { timeVisible: true, borderVisible: false },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.22 } },
    });
    series.current = instance.addSeries(CandlestickSeries, {
      upColor: colors.positive,
      downColor: colors.negative,
      wickUpColor: colors.positive,
      wickDownColor: colors.negative,
      borderVisible: false,
    });
    markers.current = createSeriesMarkers(series.current, []);
    // Volume under the candles, on its own scale in the bottom fifth.
    volume.current = instance.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    instance.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    // The legend follows the candle under the pointer, and the last candle when the pointer leaves.
    instance.subscribeCrosshairMove((param) => {
      const bar = (series.current ? param.seriesData.get(series.current) : undefined) as CandlestickData | undefined;
      const vol = (volume.current ? param.seriesData.get(volume.current) : undefined) as HistogramData | undefined;
      if (!bar || bar.open === undefined) return setHovered(null);
      setHovered({
        time: Number(bar.time),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: vol?.value ?? 0,
      });
    });
    chart.current = instance;
    lines.current = [];
    return () => {
      instance.remove();
      chart.current = null;
      series.current = null;
      volume.current = null;
      markers.current = null;
    };
  }, [colors]);

  useEffect(() => {
    series.current?.setData(candles.map((c) => ({ ...c, time: c.time as UTCTimestamp })));
    volume.current?.setData(candles.map(toVolume));
    if (candles.length) chart.current?.timeScale().fitContent();
    // toVolume only changes with colors, which recreates the chart and reruns this.
  }, [candles, colors]);

  useEffect(() => {
    if (last && candles.length) {
      series.current?.update({ ...last, time: last.time as UTCTimestamp });
      volume.current?.update(toVolume(last));
    }
  }, [last, candles.length]);

  // Trade marks as on Hyperliquid's chart: one per candle and side, buys (B) under the candle, sells (S) over it,
  // liquidations as L.
  useEffect(() => {
    if (!markers.current) return;
    if (!fills?.length || !candles.length) {
      markers.current.setMarkers([]);
      return;
    }
    const times = candles.map((c) => c.time);
    const barOf = (ms: number) => {
      const t = ms / 1000;
      if (t < times[0]) return null;
      let lo = 0;
      let hi = times.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return times[lo];
    };
    const groups = new Map<string, { time: number; buy: boolean; liquidation: boolean }>();
    for (const fill of fills) {
      if (fill.time === null) continue;
      const time = barOf(fill.time);
      if (time === null) continue;
      const buy = fill.side === 'B';
      const key = `${time}-${fill.liquidation ? 'L' : buy}`;
      if (!groups.has(key)) groups.set(key, { time, buy, liquidation: fill.liquidation });
    }
    const list: SeriesMarker<Time>[] = [...groups.values()]
      .sort((a, b) => a.time - b.time)
      .map((g) => ({
        time: g.time as UTCTimestamp,
        position: g.buy ? 'belowBar' : 'aboveBar',
        shape: 'circle',
        size: 1,
        color: g.liquidation ? colors.warning : g.buy ? colors.positive : colors.negative,
        text: g.liquidation ? 'L' : g.buy ? 'B' : 'S',
      }));
    markers.current.setMarkers(list);
  }, [fills, candles, colors]);

  // Prices on the axis and the crosshair label with the market's decimals and thousands separators.
  useEffect(() => {
    const format = (value: number) =>
      value.toLocaleString(NUMBER_LOCALE, {
        minimumFractionDigits: priceDecimals,
        maximumFractionDigits: priceDecimals,
      });
    chart.current?.applyOptions({ localization: { priceFormatter: format } });
    series.current?.applyOptions({
      priceFormat: { type: 'price', precision: priceDecimals, minMove: 1 / 10 ** priceDecimals },
    });
  }, [priceDecimals, colors]);

  // Position and order lines, as on Hyperliquid: entry with the unrealized PnL, liquidation, each resting order.
  useEffect(() => {
    const target = series.current;
    if (!target) return;
    for (const line of lines.current) target.removePriceLine(line);
    const next: IPriceLine[] = [];
    if (position && position.size !== 0) {
      next.push(
        target.createPriceLine({
          price: position.entryPx,
          color: position.unrealizedPnl >= 0 ? colors.positive : colors.negative,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `PNL ${formatSignedUsd(position.unrealizedPnl)} | ${Math.abs(position.size)}`,
        }),
      );
      if (position.liquidationPx) {
        next.push(
          target.createPriceLine({
            price: position.liquidationPx,
            color: colors.warning,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: t('liqLine'),
          }),
        );
      }
    }
    for (const order of orders ?? []) {
      next.push(
        target.createPriceLine({
          price: order.px,
          color: order.isBuy ? colors.positive : colors.negative,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `${order.isBuy ? t('buyLine') : t('sellLine')} ${order.sz} | ${order.reduceOnly ? t('closeLine') : t('limitLine')}`,
        }),
      );
    }
    lines.current = next;
  }, [position, orders, colors, t]);

  // Shift + drag measures: change in % and price, and the number of candles. Esc or a plain click clears it.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const pointAt = (event: PointerEvent): Point | null => {
      const box = el.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const price = series.current?.coordinateToPrice(y);
      const bar = chart.current?.timeScale().coordinateToLogical(x);
      return price == null || bar == null ? null : { x, y, price, bar };
    };
    let dragging = false;
    const down = (event: PointerEvent) => {
      if (!event.shiftKey) {
        setRuler(null);
        return;
      }
      const from = pointAt(event);
      if (!from) return;
      // Keep the chart from panning while the ruler is drawn.
      event.stopPropagation();
      event.preventDefault();
      dragging = true;
      el.setPointerCapture(event.pointerId);
      setRuler({ from, to: from, done: false });
    };
    const move = (event: PointerEvent) => {
      if (!dragging) return;
      const to = pointAt(event);
      if (to) setRuler((current) => (current ? { ...current, to } : current));
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      setRuler((current) => (current ? { ...current, done: true } : current));
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRuler(null);
    };
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    window.addEventListener('keydown', key);
    return () => {
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
    };
  }, []);

  const measure = ruler
    ? {
        left: Math.min(ruler.from.x, ruler.to.x),
        top: Math.min(ruler.from.y, ruler.to.y),
        width: Math.abs(ruler.to.x - ruler.from.x),
        height: Math.abs(ruler.to.y - ruler.from.y),
        change: ruler.to.price - ruler.from.price,
        pct: ruler.from.price ? (ruler.to.price / ruler.from.price - 1) * 100 : 0,
        bars: Math.round(ruler.to.bar - ruler.from.bar),
      }
    : null;
  const legend = hovered ?? last ?? candles[candles.length - 1] ?? null;
  const fmt = (value: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: priceDecimals, maximumFractionDigits: priceDecimals });
  const digits = (value: number) => (Math.abs(value) >= 100 ? 2 : Math.abs(value) >= 1 ? 4 : 6);

  return (
    <div className={styles.wrap}>
      <div
        ref={container}
        className={styles.chart}
      />
      {legend ? (
        <div
          className={clsx(styles.legend, legend.close >= legend.open ? styles.up : styles.down)}
          aria-hidden="true"
        >
          <span>
            O <b>{fmt(legend.open)}</b>
          </span>
          <span>
            H <b>{fmt(legend.high)}</b>
          </span>
          <span>
            L <b>{fmt(legend.low)}</b>
          </span>
          <span>
            C <b>{fmt(legend.close)}</b>
          </span>
          <span>
            <b>
              {legend.close - legend.open >= 0 ? '+' : '−'}
              {fmt(Math.abs(legend.close - legend.open))} ({legend.close - legend.open >= 0 ? '+' : '−'}
              {Math.abs(legend.open ? (legend.close / legend.open - 1) * 100 : 0).toFixed(2)}%)
            </b>
          </span>
        </div>
      ) : null}
      {measure && ruler ? (
        <div
          className={clsx(styles.ruler, measure.change >= 0 ? styles.up : styles.down)}
          style={{ left: measure.left, top: measure.top, width: measure.width, height: measure.height }}
          aria-hidden="true"
        >
          <span
            className={styles.rulerLabel}
            style={ruler.to.y >= ruler.from.y ? { top: '100%' } : { bottom: '100%' }}
          >
            {measure.pct >= 0 ? '+' : '−'}
            {Math.abs(measure.pct).toFixed(2)}% ({measure.change >= 0 ? '+' : '−'}
            {Math.abs(measure.change).toFixed(digits(ruler.from.price))}),{' '}
            {t('bars', { count: Math.abs(measure.bars) })}
          </span>
        </div>
      ) : null}
    </div>
  );
};

export default PriceChart;
