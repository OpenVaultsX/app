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
import { useCandles, type Candle, type CandleInterval } from '@/lib/hooks/useMarketData';
import { changeDecimals, intervalSeconds, measure } from '@/lib/terminal/chartMath';
import { useChartColors } from '@/lib/theme';

import styles from './PriceChart.module.scss';
import { formatDuration, formatSignedUsd, NUMBER_LOCALE } from '@/lib/utils/format';

/** The vault's position in this market, drawn as its entry and liquidation lines. */
export type ChartPosition = { size: number; entryPx: number; unrealizedPnl: number; liquidationPx: number | null };
/** A resting order in this market, drawn as a dashed line at its price (a trigger order at its trigger price). */
export type ChartOrder = {
  px: number;
  sz: number;
  isBuy: boolean;
  reduceOnly: boolean;
  /** A stop or take-profit order: Hyperliquid's type name ("Stop Market") goes on the line. */
  trigger?: string | null;
};

type Props = {
  /** The market charted; the candle stream is read here, so a forming bar re-renders the chart alone. */
  coin: string | undefined;
  /** Candle interval ("15m"): the measure tool turns bars into time with it. */
  interval: CandleInterval;
  /** The vault's trades in this market: B under the candle it happened in, S over it. */
  fills?: Fill[];
  position?: ChartPosition | null;
  orders?: ChartOrder[];
  /** Decimals the market's prices carry, for the price axis and the legend. */
  priceDecimals: number;
};

/** A point of the ruler, in chart pixels and in price / bar terms. */
type Point = { x: number; y: number; price: number; bar: number };
type Ruler = { from: Point; to: Point; done: boolean };
/** The right-click menu: where it opened and what was under the pointer. */
type Menu = { x: number; y: number; price: number; time: number | null };

const PriceChart: React.FC<Props> = ({ coin, interval, fills, position, orders, priceDecimals }) => {
  const t = useTranslations('Terminal');
  const { candles, last, loadOlder } = useCandles(coin, interval);
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  // The first bar and the bar count the series was last given: a longer series that starts earlier is older history
  // prepended, and the view keeps its place instead of fitting again.
  const shown = useRef<{ first: number; count: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const [hovered, setHovered] = useState<Candle | null>(null);
  const [ruler, setRuler] = useState<Ruler | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // The pointer handlers are bound once; they read the current tool state through refs.
  const measuringRef = useRef(false);
  const rulerRef = useRef<Ruler | null>(null);
  const colors = useChartColors();
  const toVolume = (c: Candle) => ({
    time: c.time as UTCTimestamp,
    value: c.volume,
    color: c.close >= c.open ? colors.positiveVolume : colors.negativeVolume,
  });
  useEffect(() => {
    measuringRef.current = measuring;
  }, [measuring]);
  useEffect(() => {
    rulerRef.current = ruler;
  }, [ruler]);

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
      // Both crosshair lines follow the pointer exactly instead of snapping to the candle; the price under the
      // pointer shows on the right axis and its time on the bottom one.
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { labelVisible: true, style: LineStyle.Dashed },
        horzLine: { labelVisible: true, style: LineStyle.Dashed },
      },
      timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false },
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
    // Dragging back to within a few bars of the first one held fetches the page before it.
    const onRange = (range: { from: number } | null) => {
      if (range && range.from < 10) loadOlderRef.current();
    };
    instance.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    lines.current = [];
    return () => {
      instance.remove();
      chart.current = null;
      shown.current = null;
      series.current = null;
      volume.current = null;
      markers.current = null;
    };
  }, [colors]);

  useEffect(() => {
    const scale = chart.current?.timeScale();
    const before = shown.current;
    const range = scale?.getVisibleLogicalRange() ?? null;
    series.current?.setData(candles.map((c) => ({ ...c, time: c.time as UTCTimestamp })));
    volume.current?.setData(candles.map(toVolume));
    const prepended = before && candles.length > before.count && (candles[0]?.time ?? 0) < before.first;
    if (prepended && range) {
      const added = candles.length - before.count;
      scale?.setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
    } else if (candles.length) scale?.fitContent();
    shown.current = candles.length ? { first: candles[0].time, count: candles.length } : null;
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

  // Position and order lines, as on Hyperliquid: entry with the unrealized PnL and size, liquidation, each resting
  // order at its price, each stop or take-profit at its trigger.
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
      if (!(order.px > 0)) continue;
      next.push(
        target.createPriceLine({
          price: order.px,
          color: order.trigger ? colors.accent : order.isBuy ? colors.positive : colors.negative,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: order.trigger
            ? `${order.trigger} ${order.sz}`
            : `${order.isBuy ? t('buyLine') : t('sellLine')} ${order.sz} | ${order.reduceOnly ? t('closeLine') : t('limitLine')}`,
        }),
      );
    }
    lines.current = next;
  }, [position, orders, colors, t]);

  // The ruler: Shift + drag, or the Measure tool (one click starts it, the next ends it). Esc or a plain click clears
  // a finished one. The right-click menu offers the price and time under the pointer.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const pointAt = (event: MouseEvent): Point | null => {
      const box = el.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const price = series.current?.coordinateToPrice(y);
      const bar = chart.current?.timeScale().coordinateToLogical(x);
      return price == null || bar == null ? null : { x, y, price, bar };
    };
    let dragging = false;
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      setMenu(null);
      const armed = measuringRef.current;
      if (!event.shiftKey && !armed) {
        setRuler((current) => (current?.done ? null : current));
        return;
      }
      const point = pointAt(event);
      if (!point) return;
      // Keep the chart from panning while the ruler is drawn.
      event.stopPropagation();
      event.preventDefault();
      if (armed && !event.shiftKey) {
        const live = rulerRef.current;
        if (live && !live.done) {
          setRuler({ ...live, to: point, done: true });
          setMeasuring(false);
        } else {
          setRuler({ from: point, to: point, done: false });
        }
        return;
      }
      dragging = true;
      el.setPointerCapture(event.pointerId);
      setRuler({ from: point, to: point, done: false });
    };
    const move = (event: PointerEvent) => {
      const live = rulerRef.current;
      if (!dragging && !(measuringRef.current && live && !live.done)) return;
      const to = pointAt(event);
      if (to) setRuler((current) => (current && !current.done ? { ...current, to } : current));
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      setRuler((current) => (current ? { ...current, done: true } : current));
    };
    const context = (event: MouseEvent) => {
      const point = pointAt(event);
      if (!point) return;
      event.preventDefault();
      const time = chart.current?.timeScale().coordinateToTime(point.x);
      setMenu({ x: point.x, y: point.y, price: point.price, time: typeof time === 'number' ? time : null });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setRuler(null);
      setMeasuring(false);
      setMenu(null);
    };
    // The menu sits beside the chart in the wrapper: a press anywhere else closes it.
    const outside = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setMenu(null);
    };
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('contextmenu', context);
    window.addEventListener('keydown', key);
    document.addEventListener('mousedown', outside);
    return () => {
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('contextmenu', context);
      window.removeEventListener('keydown', key);
      document.removeEventListener('mousedown', outside);
    };
  }, []);

  const fmt = (value: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: priceDecimals, maximumFractionDigits: priceDecimals });
  const clock = (seconds: number) =>
    new Date(seconds * 1000).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
    setMenu(null);
  };

  const reading = ruler ? measure(ruler.from, ruler.to, intervalSeconds(interval)) : null;
  const box = ruler
    ? {
        left: Math.min(ruler.from.x, ruler.to.x),
        top: Math.min(ruler.from.y, ruler.to.y),
        width: Math.abs(ruler.to.x - ruler.from.x),
        height: Math.abs(ruler.to.y - ruler.from.y),
      }
    : null;
  const legend = hovered ?? last ?? candles[candles.length - 1] ?? null;
  const sign = (value: number) => (value >= 0 ? '+' : '−');

  return (
    <div
      ref={wrap}
      className={styles.wrap}
    >
      <div
        ref={container}
        className={clsx(styles.chart, measuring && styles.measuring)}
      />
      <div className={styles.tools}>
        <button
          type="button"
          className={clsx(styles.tool, measuring && styles.toolOn)}
          aria-pressed={measuring}
          title={t('measureHint')}
          onClick={() => {
            setMeasuring((value) => !value);
            setRuler(null);
          }}
        >
          {t('measure')}
        </button>
        <button
          type="button"
          className={styles.tool}
          onClick={() => chart.current?.timeScale().fitContent()}
        >
          {t('resetView')}
        </button>
      </div>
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
              {sign(legend.close - legend.open)}
              {fmt(Math.abs(legend.close - legend.open))} ({sign(legend.close - legend.open)}
              {Math.abs(legend.open ? (legend.close / legend.open - 1) * 100 : 0).toFixed(2)}%)
            </b>
          </span>
        </div>
      ) : null}
      {measuring && !ruler ? <p className={styles.hint}>{t('measureStart')}</p> : null}
      {reading && ruler && box ? (
        <div
          className={clsx(styles.ruler, reading.change >= 0 ? styles.up : styles.down)}
          style={box}
          aria-hidden="true"
        >
          <span
            className={styles.rulerLabel}
            style={ruler.to.y >= ruler.from.y ? { top: '100%' } : { bottom: '100%' }}
          >
            <span>
              {sign(reading.change)}
              {Math.abs(reading.change).toLocaleString(NUMBER_LOCALE, {
                maximumFractionDigits: changeDecimals(ruler.from.price),
              })}{' '}
              ({sign(reading.pct)}
              {Math.abs(reading.pct).toFixed(2)}%)
            </span>
            <span>
              {t('bars', { count: Math.abs(reading.bars) })}, {formatDuration(reading.seconds)}
            </span>
          </span>
        </div>
      ) : null}
      {menu ? (
        <div
          className={styles.menu}
          role="menu"
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void copy(menu.price.toFixed(priceDecimals), t('copiedPrice'))}
          >
            {t('copyPrice', { price: fmt(menu.price) })}
          </button>
          {menu.time !== null ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => void copy(new Date(menu.time! * 1000).toISOString(), t('copiedTime'))}
            >
              {t('copyTime', { time: clock(menu.time) })}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMeasuring(true);
              const bar = chart.current?.timeScale().coordinateToLogical(menu.x);
              if (bar != null) {
                const point = { x: menu.x, y: menu.y, price: menu.price, bar };
                setRuler({ from: point, to: point, done: false });
              }
              setMenu(null);
            }}
          >
            {t('measureFromHere')}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              chart.current?.timeScale().fitContent();
              setMenu(null);
            }}
          >
            {t('resetView')}
          </button>
        </div>
      ) : null}
      {copied ? (
        <p
          className={styles.copied}
          role="status"
        >
          {copied}
        </p>
      ) : null}
    </div>
  );
};

export default PriceChart;
